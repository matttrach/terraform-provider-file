#!/usr/bin/env bash
set -euo pipefail

# Remote calls (git fetch) go through retry_remote: transient errors only, backoff of at least 3s.
# shellcheck source=SCRIPTDIR/lib/retry.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/retry.sh"

# Cache starting directory
START_DIR="$(pwd)"

cd "${WORKSPACE}/tags/${TAG}"

# Fetch all tags from the remote origin so GoReleaser can find the previous tag for changelogs.
# A failed fetch fails the release: without the previous tags the changelog would be wrong.
echo "Fetching all tags from remote origin..."
retry_remote git fetch origin --tags --quiet

# Force tag HEAD with the current release tag locally so GoReleaser knows exactly what version it is building
echo "Locally tagging HEAD with ${TAG}..."
git tag "${TAG}" HEAD -f

# Release artifacts (e.g. registry manifests) are repository-owned and must be committed;
# see .github/ci/CONTRACT.md "Conventional root files".

cd "${START_DIR}"
