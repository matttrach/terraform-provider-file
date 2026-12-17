/**
 * Reports whether the workflow actor is a release maintainer.
 *
 * RELEASE_MAINTAINERS comes from the CI contract key CI_RELEASE_MAINTAINERS
 * (see .github/ci/CONTRACT.md). It accepts a comma/space separated list of
 * GitHub logins or a JSON array of logins.
 *
 * Sets the `is_maintainer` output.
 */

/**
 * Parses a maintainer list.
 * @param {string} raw - "alice, bob", "alice bob" or '["alice","bob"]'
 * @param {{ warning: Function }} core - GitHub Actions core
 * @returns {Promise<string[]>} Logins
 */
export async function parseMaintainers(raw, core) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      // Text that starts with '[' either parses to an Array or throws.
      return JSON.parse(trimmed)
        .map((m) => String(m).trim())
        .filter((m) => m.length > 0);
    } catch (parseErr) {
      await core.warning(`Failed to parse RELEASE_MAINTAINERS JSON: ${parseErr.message}`);
    }
    return [];
  }
  return trimmed.split(/[\s,]+/).filter((m) => m.length > 0);
}

export default async ({ context, core, process }) => {
  try {
    const maintainersRaw = process.env.RELEASE_MAINTAINERS;
    if (!maintainersRaw || !maintainersRaw.trim()) {
      throw new Error('RELEASE_MAINTAINERS is empty; set CI_RELEASE_MAINTAINERS in `make ci-config`');
    }
    const maintainers = await parseMaintainers(maintainersRaw, core);
    const actorRaw = context.actor || 'unknown';
    // Compare the exact login; the sanitized form is only for logging so
    // that e.g. "foo[bot]" can never match a maintainer named "foobot".
    const actor = actorRaw.replace(/[^a-zA-Z0-9_-]/g, '');
    const isMaintainer = maintainers.includes(actorRaw);
    await core.info(`Actor: ${actor}, Is Maintainer: ${Boolean(isMaintainer)}`);
    await core.setOutput('is_maintainer', isMaintainer);
  } catch (err) {
    await core.setFailed(`Error checking maintainer status: ${err.message}`);
    await core.setOutput('is_maintainer', false);
  }
};
