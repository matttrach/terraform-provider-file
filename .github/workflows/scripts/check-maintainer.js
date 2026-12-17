import { logRetries } from './lib/log-retries.js';
import { withRetry } from './lib/with-retry.js';

/**
 * Fails the step unless the workflow actor is an admin of the repository.
 *
 * A release maintainer is a repository admin, as reported by the GitHub API, so access to the
 * manual release workflows is managed in the repository settings rather than in a list of logins.
 *
 * Both `github.actor` and `github.triggering_actor` must be admins: a re-run keeps the original
 * `github.actor` (and its privileges) while `github.triggering_actor` is the person who started the
 * re-run, so checking only one of them would let a non-admin re-run an admin's release.
 *
 * Sets the `is_maintainer` output.
 */

/**
 * Returns the logins that must be admins: the actor and, when it differs, the triggering actor.
 * @param {{ actor?: string }} context - The actions/github-script `context` object
 * @param {{ env: Record<string, string | undefined> }} process - The process (for GITHUB_TRIGGERING_ACTOR)
 * @returns {string[]} Logins to check
 */
export function actorsToCheck(context, process) {
  const logins = [context.actor, process.env.GITHUB_TRIGGERING_ACTOR]
    .map((login) => (login || '').trim())
    .filter((login) => login.length > 0);
  if (logins.length === 0) {
    throw new Error('the workflow actor is unknown');
  }
  return [...new Set(logins)];
}

export default async ({ github, context, core, process }) => {
  try {
    const { owner, repo } = context.repo;
    const denied = [];
    for (const username of actorsToCheck(context, process)) {
      const { data } = await withRetry(
        () => github.rest.repos.getCollaboratorPermissionLevel({ owner, repo, username }),
        logRetries(core),
      );
      // `permission` is the classic role (admin, write, read or none); the maintain role reports
      // write, so only a repository admin passes.
      const isAdmin = data?.permission === 'admin';
      await core.info(`Actor: ${username}, Permission: ${data?.permission}, Is Maintainer: ${isAdmin}`);
      if (!isAdmin) {
        denied.push(username);
      }
    }
    if (denied.length > 0) {
      throw new Error(`${denied.join(', ')} must be an admin of ${owner}/${repo} to run a manual release`);
    }
    await core.setOutput('is_maintainer', true);
  } catch (err) {
    await core.setOutput('is_maintainer', false);
    await core.setFailed(`Error checking maintainer status: ${err.message}`);
  }
};
