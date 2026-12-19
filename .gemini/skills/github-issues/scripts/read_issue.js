#!/usr/bin/env node
import { parseArgs } from 'node:util';
import {
  describeProjectError,
  getGhCliOctokit,
  getOctokit,
  getRepoDetails,
  isMainModule,
  parseIssueRef,
  HIDDEN_PROJECT_HINT,
} from './auth.js';
import { formatDate, summarizeIssue } from './list_issues.js';
import { withRetry } from './lib/with-retry.js';

const MAX_PAGES = 50;
const RELATED_PAGE_SIZE = 100;

const REF_NODE_FIELDS = `
          number
          title
          state
          url
          repository { nameWithOwner }`;

const SUB_ISSUES_CONNECTION = `subIssues(first: ${RELATED_PAGE_SIZE}, after: $subIssuesAfter) {
        pageInfo { hasNextPage endCursor }
        nodes {${REF_NODE_FIELDS}
        }
      }`;

const LINKED_PRS_CONNECTION = `closedByPullRequestsReferences(first: ${RELATED_PAGE_SIZE}, after: $linkedPrsAfter, includeClosedPrs: true) {
        pageInfo { hasNextPage endCursor }
        nodes {${REF_NODE_FIELDS}
        }
      }`;

const RELATED_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $subIssuesAfter: String, $linkedPrsAfter: String) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      parent {${REF_NODE_FIELDS}
      }
      ${SUB_ISSUES_CONNECTION}
      ${LINKED_PRS_CONNECTION}
    }
  }
}
`;

const SUB_ISSUES_PAGE_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $subIssuesAfter: String) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      ${SUB_ISSUES_CONNECTION}
    }
  }
}
`;

const LINKED_PRS_PAGE_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $linkedPrsAfter: String) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      ${LINKED_PRS_CONNECTION}
    }
  }
}
`;

const FIELD_NAME = 'field { ... on ProjectV2FieldCommon { name } }';

const PROJECT_ITEMS_CONNECTION = `projectItems(first: 50) {
        totalCount
        nodes {
          isArchived
          project { number title url closed }
          fieldValues(first: 50) {
            pageInfo { hasNextPage }
            nodes {
              __typename
              ... on ProjectV2ItemFieldSingleSelectValue { name ${FIELD_NAME} }
              ... on ProjectV2ItemFieldTextValue { text ${FIELD_NAME} }
              ... on ProjectV2ItemFieldNumberValue { number ${FIELD_NAME} }
              ... on ProjectV2ItemFieldDateValue { date ${FIELD_NAME} }
              ... on ProjectV2ItemFieldIterationValue { title startDate ${FIELD_NAME} }
            }
          }
        }
      }`;

const PROJECTS_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issueOrPullRequest(number: $number) {
      ... on Issue { ${PROJECT_ITEMS_CONNECTION} }
      ... on PullRequest { ${PROJECT_ITEMS_CONNECTION} }
    }
  }
}
`;

const REACTION_LABELS = {
  '+1': '👍',
  '-1': '👎',
  laugh: '😄',
  hooray: '🎉',
  confused: '😕',
  heart: '❤️',
  rocket: '🚀',
  eyes: '👀',
};

/**
 * Cleans markdown for reading: normalizes line endings and, unless `raw` is set,
 * removes HTML comments (e.g. issue template hints) that GitHub does not render.
 * @param {string} text
 * @param {boolean} [raw=false]
 * @returns {string}
 */
export function cleanBody(text, raw = false) {
  const normalized = (text || '').replace(/\r\n?/g, '\n');
  if (raw) {
    return normalized;
  }
  return normalized
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Parses CLI arguments for read_issue.js.
 * @param {string[]} argv
 * @returns {object} Parsed options
 */
export function parseReadArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      repo: { type: 'string', short: 'R' },
      'no-comments': { type: 'boolean', default: false },
      last: { type: 'string' },
      related: { type: 'boolean', short: 'r', default: false },
      projects: { type: 'boolean', default: false },
      raw: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  let last;
  if (values.last !== undefined) {
    last = parseInt(values.last, 10);
    if (!Number.isInteger(last) || last < 1 || String(last) !== values.last.trim()) {
      throw new Error(`Invalid --last '${values.last}'. Expected a positive integer.`);
    }
  }

  if (positionals.length > 1) {
    throw new Error(`Expected a single issue reference, got: ${positionals.join(' ')}`);
  }

  return {
    target: positionals[0],
    repo: values.repo,
    includeComments: !values['no-comments'],
    last,
    related: values.related,
    projects: values.projects,
    raw: values.raw,
    json: values.json,
    help: values.help,
  };
}

/**
 * Fetches every page of a list endpoint that accepts `page` / `per_page`, up to MAX_PAGES.
 * @param {(page: number) => Promise<{data: object[]}>} fetchPage - Requests one page of 100 items
 * @returns {Promise<{items: object[], truncated: boolean}>} `truncated` is true when the
 *   page limit was reached while full pages were still being returned
 */
async function fetchAllPages(fetchPage) {
  const items = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data } = await fetchPage(page);
    const pageItems = data || [];
    items.push(...pageItems);
    if (pageItems.length < 100) {
      return { items, truncated: false };
    }
  }
  return { items, truncated: true };
}

/**
 * Builds the warning reported when a paginated list hit the page limit.
 * @param {number} count - Items retrieved before stopping
 * @param {string} label - Plural noun for the items
 * @returns {string}
 */
function truncationWarning(count, label) {
  return `Stopped after ${count} ${label} (page limit reached); the list may be incomplete.`;
}

/**
 * Fetches only the trailing comment page(s) needed to return the last N comments.
 * Uses the issue's comment count to pick the starting page, keeps paging while full pages
 * come back (the count can be stale), and falls back to a full fetch if deletions left
 * fewer comments than requested.
 * @param {(page: number) => Promise<{data: object[]}>} fetchPage - Requests one page of 100 comments
 * @param {number} count - Comment count reported by the issue
 * @param {number} last - Number of trailing comments wanted
 * @returns {Promise<{comments: object[], total: number, truncated: boolean}>}
 */
async function fetchLastComments(fetchPage, count, last) {
  const startIndex = Math.max(0, count - last);
  const startPage = Math.floor(startIndex / 100) + 1;
  const collected = [];
  let truncated = true;
  for (let page = startPage; page < startPage + MAX_PAGES; page++) {
    const { data } = await fetchPage(page);
    const items = data || [];
    collected.push(...items);
    if (items.length < 100) {
      truncated = false;
      break;
    }
  }
  if (collected.length < last && startPage > 1) {
    const { items: all, truncated: allTruncated } = await fetchAllPages(fetchPage);
    return { comments: all.slice(-last), total: all.length, truncated: allTruncated };
  }
  return { comments: collected.slice(-last), total: (startPage - 1) * 100 + collected.length, truncated };
}

/**
 * Normalizes a GraphQL issue/PR reference node.
 * @param {object} node
 * @returns {object}
 */
function normalizeRefNode(node) {
  return {
    repository: node.repository?.nameWithOwner || null,
    number: node.number,
    title: node.title,
    state: node.state ? node.state.toLowerCase() : null,
    html_url: node.url,
  };
}

/**
 * Follows a GraphQL connection's cursors until every node is collected or MAX_PAGES is reached.
 * @param {object} params
 * @param {Function} params.octokit - Octokit instance (uses `graphql`)
 * @param {object} [params.first] - The connection from the initial query ({pageInfo, nodes})
 * @param {string} params.query - Query that fetches one page of the connection
 * @param {string} params.cursorVar - Name of the `after` cursor variable in the query
 * @param {string} params.field - Connection field name under `repository.issue`
 * @param {object} params.variables - Base query variables
 * @returns {Promise<{nodes: object[], truncated: boolean}>}
 */
async function paginateConnection({ octokit, first, query, cursorVar, field, variables }) {
  const nodes = [...(first?.nodes || [])];
  let pageInfo = first?.pageInfo;
  let pages = 1;
  while (pageInfo?.hasNextPage && pageInfo.endCursor && pages < MAX_PAGES) {
    const res = await octokit.graphql(query, { ...variables, [cursorVar]: pageInfo.endCursor });
    const conn = res?.repository?.issue?.[field];
    nodes.push(...(conn?.nodes || []));
    pageInfo = conn?.pageInfo;
    pages++;
  }
  return { nodes, truncated: Boolean(pageInfo?.hasNextPage) };
}

/**
 * Collects related items for an issue: parent / sub-issues, linked closing PRs (GraphQL),
 * and cross-references and referencing commits from the issue timeline (REST).
 * Each source is fetched independently; failures are reported in `errors` rather than thrown.
 * Transient failures of a timeline page are retried with backoff first.
 * @param {object} params
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<object>}
 */
export async function fetchRelated({ octokit, owner, repo, number, retry }) {
  const related = {
    parent: null,
    subIssues: [],
    linkedPullRequests: [],
    crossReferences: [],
    referencingCommits: [],
    closedByCommit: null,
    errors: [],
  };

  try {
    const res = await octokit.graphql(RELATED_QUERY, { owner, repo, number });
    const node = res?.repository?.issue;
    if (node?.parent) {
      related.parent = normalizeRefNode(node.parent);
    }
    const connections = [
      {
        field: 'subIssues',
        target: 'subIssues',
        query: SUB_ISSUES_PAGE_QUERY,
        cursorVar: 'subIssuesAfter',
        label: 'sub-issues',
      },
      {
        field: 'closedByPullRequestsReferences',
        target: 'linkedPullRequests',
        query: LINKED_PRS_PAGE_QUERY,
        cursorVar: 'linkedPrsAfter',
        label: 'linked pull requests',
      },
    ];
    for (const conn of connections) {
      const { nodes, truncated } = await paginateConnection({
        octokit,
        first: node?.[conn.field],
        query: conn.query,
        cursorVar: conn.cursorVar,
        field: conn.field,
        variables: { owner, repo, number },
      });
      related[conn.target] = nodes.map(normalizeRefNode);
      if (truncated) {
        related.errors.push(
          `Only the first ${nodes.length} ${conn.label} were retrieved (page limit reached); the list is incomplete.`,
        );
      }
    }
  } catch (err) {
    related.errors.push(`GraphQL relationships unavailable: ${err.message}`);
  }

  try {
    const { items: events, truncated: timelineTruncated } = await fetchAllPages((page) =>
      withRetry(
        () => octokit.rest.issues.listEventsForTimeline({ owner, repo, issue_number: number, per_page: 100, page }),
        retry,
      ),
    );
    if (timelineTruncated) {
      related.errors.push(
        `${truncationWarning(events.length, 'timeline events')} Cross-references and commits may be missing.`,
      );
    }
    const seen = new Set();
    for (const ev of events) {
      if (ev.event === 'cross-referenced' && ev.source?.issue) {
        const src = ev.source.issue;
        const repoName = src.repository?.full_name || `${owner}/${repo}`;
        const key = `${repoName}#${src.number}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        related.crossReferences.push({
          repository: repoName,
          number: src.number,
          title: src.title,
          state: src.pull_request?.merged_at ? 'merged' : src.state,
          is_pull_request: Boolean(src.pull_request),
          html_url: src.html_url,
          referenced_by: ev.actor?.login || null,
          referenced_at: ev.created_at || null,
        });
      } else if (ev.event === 'referenced' && ev.commit_id) {
        related.referencingCommits.push({
          sha: ev.commit_id,
          url: ev.commit_url || null,
          actor: ev.actor?.login || null,
          created_at: ev.created_at || null,
        });
      } else if (ev.event === 'closed' && ev.commit_id) {
        related.closedByCommit = {
          sha: ev.commit_id,
          url: ev.commit_url || null,
          actor: ev.actor?.login || null,
          created_at: ev.created_at || null,
        };
      }
    }
  } catch (err) {
    related.errors.push(`Timeline unavailable: ${err.message}`);
  }

  return related;
}

/**
 * Normalizes one GitHub Projects (v2) field value node to `[fieldName, value]`.
 * Returns null for unsupported field types, empty values, and the built-in
 * Title field (it repeats the issue title).
 * @param {object} node
 * @returns {[string, string|number]|null}
 */
export function normalizeProjectFieldValue(node) {
  const name = node?.field?.name;
  if (!name || name === 'Title') {
    return null;
  }
  let value;
  switch (node.__typename) {
    case 'ProjectV2ItemFieldSingleSelectValue':
      value = node.name;
      break;
    case 'ProjectV2ItemFieldTextValue':
      value = node.text;
      break;
    case 'ProjectV2ItemFieldNumberValue':
      value = node.number;
      break;
    case 'ProjectV2ItemFieldDateValue':
      value = node.date;
      break;
    case 'ProjectV2ItemFieldIterationValue':
      value = node.startDate ? `${node.title} (starts ${node.startDate})` : node.title;
      break;
    default:
      return null;
  }
  return value === undefined || value === null || value === '' ? null : [name, value];
}

/**
 * Fetches the GitHub Projects (v2) an issue or pull request belongs to, with
 * each item's field values (e.g. Status). Failures (including a token without
 * the read:project scope) are reported in `errors` rather than thrown. When
 * GitHub returns partial data with the errors, the readable items are kept.
 * Transient failures are retried with backoff first.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {number} params.number
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<{items: Array<{number: number, title: string, url: string, closed: boolean,
 *   archived: boolean, fields: Record<string, string|number>}>, errors: string[]}>}
 */
export async function fetchProjects({ octokit, owner, repo, number, retry }) {
  const projects = { items: [], errors: [] };
  let res;
  let partialError;
  try {
    res = await withRetry(() => octokit.graphql(PROJECTS_QUERY, { owner, repo, number }), retry);
  } catch (err) {
    if (!err?.data?.repository?.issueOrPullRequest) {
      projects.errors.push(`Projects unavailable: ${describeProjectError(err)}`);
      return projects;
    }
    res = err.data;
    partialError = err;
  }
  const connection = res?.repository?.issueOrPullRequest?.projectItems;
  if (!connection) {
    // Without the connection nothing is known, so this must not read as "Not in any project"
    projects.errors.push(
      `Projects unavailable: ${partialError ? describeProjectError(partialError) : 'GitHub returned no project items for the issue.'}`,
    );
    return projects;
  }
  if (partialError) {
    projects.errors.push(`Some project data is missing: ${describeProjectError(partialError)}`);
  }
  const nodes = connection.nodes || [];
  let hidden = 0;
  for (const node of nodes) {
    if (!node?.project) {
      hidden += 1;
      continue;
    }
    const fields = {};
    for (const fv of node.fieldValues?.nodes || []) {
      const entry = normalizeProjectFieldValue(fv);
      if (entry) {
        fields[entry[0]] = entry[1];
      }
    }
    if (node.fieldValues?.pageInfo?.hasNextPage) {
      projects.errors.push(
        `Only the first ${node.fieldValues.nodes?.length ?? 0} field values of project '${node.project.title}' were retrieved; some fields may be missing.`,
      );
    }
    projects.items.push({
      number: node.project.number,
      title: node.project.title,
      url: node.project.url,
      closed: Boolean(node.project.closed),
      archived: Boolean(node.isArchived),
      fields,
    });
  }
  const total = Number.isInteger(connection?.totalCount) ? connection.totalCount : nodes.length;
  if (hidden > 0) {
    projects.errors.push(
      `${hidden} project item(s) are hidden because the token cannot read their project; ${HIDDEN_PROJECT_HINT}`,
    );
  }
  if (total > nodes.length) {
    projects.errors.push(`Only the first ${nodes.length} of ${total} project items were retrieved.`);
  }
  return projects;
}

/**
 * Reads an issue with its description, comments, and optionally related items.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {number} params.number
 * @param {boolean} [params.includeComments=true]
 * @param {number} [params.last] - Only return the last N comments
 * @param {boolean} [params.related=false]
 * @param {boolean} [params.projects=false] - Include GitHub Projects (v2) membership and field values
 * @param {() => Promise<import('octokit').Octokit>} [params.getProjectsOctokit] - Returns the client used for
 *   projects (the CLI passes getGhCliOctokit so the gh login is used); defaults to `octokit`
 * @param {boolean} [params.raw=false] - Keep HTML comments in bodies
 * @param {object} [params.retry] - withRetry options for comment, timeline and project requests (test seam)
 * @returns {Promise<{issue: object, body: string, reactions: object, closedBy: string|null, comments: object[], totalComments: number, warnings: string[], related: object|null, projects?: object}>}
 */
export async function readIssue({
  octokit,
  owner,
  repo,
  number,
  includeComments = true,
  last,
  related = false,
  projects = false,
  getProjectsOctokit = async () => octokit,
  raw: keepRaw = false,
  retry,
}) {
  const { data: raw } = await octokit.rest.issues.get({ owner, repo, issue_number: number });

  let comments = [];
  let fetchedTotal = 0;
  const warnings = [];
  if (includeComments && (raw.comments ?? 0) > 0) {
    const fetchCommentsPage = (page) =>
      withRetry(
        () => octokit.rest.issues.listComments({ owner, repo, issue_number: number, per_page: 100, page }),
        retry,
      );
    let rawComments;
    let truncated;
    if (last) {
      ({
        comments: rawComments,
        total: fetchedTotal,
        truncated,
      } = await fetchLastComments(fetchCommentsPage, raw.comments, last));
    } else {
      ({ items: rawComments, truncated } = await fetchAllPages(fetchCommentsPage));
      fetchedTotal = rawComments.length;
    }
    if (truncated) {
      warnings.push(truncationWarning(fetchedTotal, 'comments'));
    }
    comments = rawComments.map((c) => ({
      id: c.id,
      author: c.user?.login || 'ghost',
      author_association: c.author_association || null,
      created_at: c.created_at || null,
      updated_at: c.updated_at || null,
      html_url: c.html_url,
      body: cleanBody(c.body, keepRaw),
    }));
  }
  const totalComments = includeComments ? fetchedTotal : (raw.comments ?? 0);

  const reactions = {};
  for (const [key, emoji] of Object.entries(REACTION_LABELS)) {
    const count = raw.reactions?.[key] || 0;
    if (count > 0) {
      reactions[emoji] = count;
    }
  }

  const result = {
    issue: { repository: `${owner}/${repo}`, ...summarizeIssue(raw) },
    body: cleanBody(raw.body, keepRaw),
    reactions,
    closedBy: raw.closed_by?.login || null,
    comments,
    totalComments,
    warnings,
    related: related ? await fetchRelated({ octokit, owner, repo, number, retry }) : null,
  };
  if (projects) {
    let projectsOctokit;
    try {
      projectsOctokit = await getProjectsOctokit();
    } catch (err) {
      result.projects = { items: [], errors: [`Projects unavailable: ${err.message}`] };
    }
    if (projectsOctokit) {
      result.projects = await fetchProjects({ octokit: projectsOctokit, owner, repo, number, retry });
    }
  }
  return result;
}

/**
 * Summarizes the project lookup of a readIssue result: its warnings, and whether the projects
 * could not be read at all (for example a missing read:project scope), which the CLI reports
 * with exit status 1 so it is not mistaken for an issue that is in no project.
 * @param {{projects?: {errors?: string[]}}} result
 * @returns {{warnings: string[], failed: boolean}}
 */
export function projectsOutcome(result) {
  const warnings = result?.projects?.errors || [];
  return { warnings, failed: warnings.some((w) => w.startsWith('Projects unavailable')) };
}

/**
 * Reports the project lookup after the issue has been printed. The warnings go to stderr with
 * --json (where they are otherwise only inside the output) and whenever the projects could not
 * be read, so the reason for the exit status 1 is visible even when stdout is redirected.
 * @param {{projects?: {errors?: string[]}}} result
 * @param {{json?: boolean, error?: (text: string) => void}} [options]
 * @returns {number} The exit status: 1 when the projects could not be read, otherwise 0.
 */
export function reportProjectsOutcome(result, { json = false, error = console.error } = {}) {
  const { warnings, failed } = projectsOutcome(result);
  if (json || failed) {
    for (const warning of warnings) {
      error(`⚠️ ${warning}`);
    }
  }
  return failed ? 1 : 0;
}

/**
 * Renders a reference list (sub-issues, linked PRs, cross-references) as text lines.
 * @param {object[]} items
 * @param {string} defaultRepo - Repository omitted from the label when it matches
 * @returns {string}
 */
function formatRefs(items, defaultRepo) {
  return items
    .map((r) => {
      const prefix = r.repository && r.repository !== defaultRepo ? r.repository : '';
      const kind = r.is_pull_request ? 'PR ' : '';
      return `  - ${kind}${prefix}#${r.number} [${(r.state || '?').toUpperCase()}] ${r.title}  ${r.html_url}`;
    })
    .join('\n');
}

/**
 * Renders the result of readIssue as human-readable text.
 * @param {object} result
 * @returns {string}
 */
export function formatIssue(result) {
  const { issue, body, reactions, closedBy, comments, totalComments, warnings, related, projects } = result;
  const lines = [];

  lines.push(`=== Issue #${issue.number}: ${issue.title} ===`);
  if (issue.is_pull_request) {
    lines.push(
      `⚠️  #${issue.number} is a pull request. Use the github-pr skill (find_pr.js, read_comments.js) for review threads.`,
    );
  }
  const stateDesc = issue.state_reason
    ? `${issue.state.toUpperCase()} (${issue.state_reason})`
    : issue.state.toUpperCase();
  lines.push(`Repository: ${issue.repository}`);
  lines.push(`State:      ${stateDesc}${closedBy ? ` by @${closedBy}` : ''}`);
  lines.push(`Author:     @${issue.author}${issue.author_association ? ` (${issue.author_association})` : ''}`);
  lines.push(`Labels:     ${issue.labels.length ? issue.labels.join(', ') : '(none)'}`);
  lines.push(`Assignees:  ${issue.assignees.length ? issue.assignees.map((a) => `@${a}`).join(', ') : '(none)'}`);
  if (issue.milestone) {
    lines.push(`Milestone:  ${issue.milestone}`);
  }
  lines.push(`Created:    ${formatDate(issue.created_at)}`);
  lines.push(`Updated:    ${formatDate(issue.updated_at)}`);
  if (issue.closed_at) {
    lines.push(`Closed:     ${formatDate(issue.closed_at)}`);
  }
  const reactionText = Object.entries(reactions)
    .map(([emoji, count]) => `${emoji} ${count}`)
    .join('  ');
  if (reactionText) {
    lines.push(`Reactions:  ${reactionText}`);
  }
  lines.push(`URL:        ${issue.html_url}`);

  lines.push('', '--- Description ---', body.trim() || '(No description provided)');

  if (related) {
    lines.push('', '--- Related ---');
    if (related.parent) {
      lines.push('Parent issue:', formatRefs([related.parent], issue.repository));
    }
    if (related.subIssues.length) {
      lines.push(`Sub-issues (${related.subIssues.length}):`, formatRefs(related.subIssues, issue.repository));
    }
    if (related.linkedPullRequests.length) {
      lines.push(
        `Linked pull requests (${related.linkedPullRequests.length}):`,
        formatRefs(
          related.linkedPullRequests.map((p) => ({ ...p, is_pull_request: true })),
          issue.repository,
        ),
      );
    }
    if (related.crossReferences.length) {
      lines.push(
        `Referenced from (${related.crossReferences.length}):`,
        formatRefs(related.crossReferences, issue.repository),
      );
    }
    if (related.closedByCommit) {
      lines.push(`Closed by commit: ${related.closedByCommit.sha}`);
    }
    if (related.referencingCommits.length) {
      lines.push(
        `Referencing commits (${related.referencingCommits.length}):`,
        related.referencingCommits.map((c) => `  - ${c.sha}${c.actor ? ` by @${c.actor}` : ''}`).join('\n'),
      );
    }
    const hasAny =
      related.parent ||
      related.subIssues.length ||
      related.linkedPullRequests.length ||
      related.crossReferences.length ||
      related.closedByCommit ||
      related.referencingCommits.length;
    if (!hasAny) {
      lines.push('No related issues, pull requests, or commits found.');
    }
    for (const e of related.errors) {
      lines.push(`⚠️  ${e}`);
    }
  }

  if (projects) {
    lines.push('', '--- Projects ---');
    if (projects.items.length === 0 && projects.errors.length === 0) {
      lines.push('Not in any project.');
    }
    for (const p of projects.items) {
      const flags = [p.closed ? 'project closed' : '', p.archived ? 'item archived' : ''].filter(Boolean);
      const fields = Object.entries(p.fields)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ');
      lines.push(`${p.title} (#${p.number})${flags.length ? ` [${flags.join(', ')}]` : ''}  ${p.url}`);
      lines.push(`  ${fields || '(no field values set)'}`);
    }
    for (const e of projects.errors) {
      lines.push(`⚠️  ${e}`);
    }
  }

  if (totalComments === 0) {
    lines.push('', '--- Comments (0) ---', 'No comments.');
  } else if (comments.length === 0) {
    lines.push(
      '',
      `--- Comments (${totalComments}) ---`,
      '(Comments omitted; rerun without --no-comments to read them)',
    );
  } else {
    const shown =
      comments.length < totalComments ? `showing last ${comments.length} of ${totalComments}` : totalComments;
    lines.push('', `--- Comments (${shown}) ---`);
    for (const w of warnings || []) {
      lines.push(`⚠️  ${w}`);
    }
    for (const c of comments) {
      const assoc = c.author_association && c.author_association !== 'NONE' ? ` (${c.author_association})` : '';
      lines.push('', `[Comment #${c.id}] @${c.author}${assoc} on ${formatDate(c.created_at)}:`, c.body.trim());
    }
  }

  return lines.join('\n');
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: read_issue.js <issue> [options]

Reads a GitHub issue: metadata, description, and the full comment conversation.
Replaces 'gh issue view' (including --json fields, --comments, and projectItems).

Arguments:
  issue                        Issue number (123 or #123), owner/repo#123, or issue URL

Options:
  -R, --repo <owner/repo>      Target repository for bare issue numbers (overrides detection)
      --no-comments            Skip fetching comments
      --last <n>               Only show the last N comments
  -r, --related                Include parent/sub-issues, linked PRs, cross-references, and commits
      --projects               Include the GitHub Projects the issue is in, with field values such as
                               Status. Uses the gh CLI login (GITHUB_TOKEN and GH_TOKEN are set to
                               "" for it) and needs its read:project scope:
                               gh auth refresh -s read:project
                               If the projects cannot be read, the issue is still printed, the
                               reason goes to stderr, and the exit status is 1
      --raw                    Keep HTML comments (e.g. template hints) in issue and comment bodies
      --json                   Output results as JSON (issue.html_url, title, state, created_at,
                               labels, ..., plus comments, related, and projects when requested)
  -h, --help                   Show this help message

Examples:
  read_issue.js 123
  read_issue.js 123 --related
  read_issue.js 2673 --projects --no-comments
  read_issue.js 2726 --no-comments --json
  read_issue.js rancher/terraform-provider-file#42 --last 5
  read_issue.js https://github.com/owner/repo/issues/7 --json

Environment Variables:
  GH_REPO / GITHUB_REPOSITORY  Target repository in 'owner/repo' format (overrides git remote detection)
  GITHUB_TOKEN / GH_TOKEN      GitHub authentication token (falls back to 'gh auth token')
`);
}

async function main() {
  let options;
  try {
    options = parseReadArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    console.error('Run with --help for usage.');
    process.exit(1);
  }

  if (options.help) {
    printHelp();
    process.exit(0);
  }

  let owner;
  let repo;
  let number;
  try {
    const ref = parseIssueRef(options.target);
    number = ref.number;
    if (ref.owner && ref.repo) {
      ({ owner, repo } = ref);
    } else {
      ({ owner, repo } = await getRepoDetails(options.repo));
    }
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }

  try {
    const octokit = await getOctokit();
    const result = await readIssue({
      octokit,
      owner,
      repo,
      number,
      includeComments: options.includeComments,
      last: options.last,
      related: options.related,
      projects: options.projects,
      getProjectsOctokit: getGhCliOctokit,
      raw: options.raw,
    });

    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatIssue(result));
    }
    const exitCode = reportProjectsOutcome(result, { json: options.json });
    if (exitCode) {
      process.exitCode = exitCode;
    }
  } catch (err) {
    console.error(`❌ Error reading issue #${number} in ${owner}/${repo}: ${err.message}`);
    if (err.status === 404) {
      console.error(
        `💡 Tip: Verify that issue #${number} exists in ${owner}/${repo}. ` +
          'If working from a fork, set an "upstream" git remote, pass --repo owner/repo, or use owner/repo#number.',
      );
    }
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exitCode = 1;
  });
}
