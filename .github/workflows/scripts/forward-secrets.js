/**
 * Helper: forward-secrets.js
 * Description: Exports the repository secrets named in CI_FORWARD_SECRETS to the
 * later steps of the job (for `make test-large`).
 *
 * Runs through actions/github-script, outside the Nix shells, so the JSON of every
 * repository secret (CI_SECRETS_JSON) stays in this step and never reaches the
 * repository's shell, its shell hooks or its make targets. Only the allowlisted
 * names are masked and written to GITHUB_ENV; missing ones are exported empty.
 *
 * Environment:
 *   CI_SECRETS_JSON     JSON object of secrets (${{ toJSON(secrets) }})
 *   CI_FORWARD_SECRETS  Comma/space separated secret names (contract output forward_secrets)
 */
import { CONFIG_KEYS, splitList } from './contract.mjs';

/**
 * Picks the allowlisted secrets out of the secrets JSON.
 * @param {string} secretsJson - JSON object of every secret (may be empty)
 * @param {string} forwardList - Comma/space separated names to forward
 * @returns {{selected: Record<string, string>, missing: string[]}} Values to export, and names that were not set
 * @throws {Error} When a name is malformed or reserved, or the JSON is invalid (without echoing it)
 */
export function selectSecrets(secretsJson, forwardList) {
  const error = CONFIG_KEYS.CI_FORWARD_SECRETS.validate(forwardList);
  if (error) {
    throw new Error(`CI_FORWARD_SECRETS: ${error}`);
  }

  let secrets = {};
  if (secretsJson) {
    try {
      secrets = JSON.parse(secretsJson);
    } catch (parseErr) {
      // Report only the error type: the parser message can quote part of a secret.
      throw new Error(`CI_SECRETS_JSON is not valid JSON (${parseErr.name})`);
    }
    if (secrets === null || typeof secrets !== 'object' || Array.isArray(secrets)) {
      throw new Error('CI_SECRETS_JSON must be a JSON object');
    }
  }

  const selected = {};
  const missing = [];
  for (const name of splitList(forwardList)) {
    const value = Object.hasOwn(secrets, name) ? secrets[name] : undefined;
    if (value === undefined || value === null) {
      missing.push(name);
      selected[name] = '';
    } else {
      selected[name] = String(value);
    }
  }
  return { selected, missing };
}

/**
 * actions/github-script entry point.
 * @param {{core: object, process: NodeJS.Process}} args - github-script globals
 */
export default ({ core, process }) => {
  try {
    const { selected, missing } = selectSecrets(
      process.env.CI_SECRETS_JSON || '',
      process.env.CI_FORWARD_SECRETS || '',
    );
    for (const name of missing) {
      core.warning(`secret '${name}' is not set; exporting it as an empty value.`);
    }
    const names = Object.keys(selected);
    for (const name of names) {
      if (selected[name] !== '') {
        core.setSecret(selected[name]);
      }
      core.exportVariable(name, selected[name]);
    }
    core.info(`Forwarding ${names.length} secret(s) to later steps: ${names.join(', ') || 'none'}`);
  } catch (err) {
    core.setFailed(err.message);
  }
};
