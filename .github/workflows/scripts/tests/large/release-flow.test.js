/**
 * Large (end-to-end) release scenarios that are specified but not automated yet.
 * They need a sandbox repository with release-please, signing keys in Vault and
 * permission to publish releases. Each test is reported as TODO so the gap stays
 * visible in every run; see PRODUCT_MAP.md "Coverage gaps".
 */
import { describe, it } from 'node:test';

const TODO = 'needs a release sandbox with Vault signing keys (phase 2)';

describe('release flows in a sandbox repository', () => {
  it('merging a release PR publishes a signed release for the new tag', { todo: TODO });
  it('a release PR builds and publishes a release candidate after large tests pass', { todo: TODO });
  it('a maintainer can publish a manual release from a chosen commit', { todo: TODO });
  it('a non-maintainer cannot publish a manual release', { todo: TODO });
  it('an approved and reviewed pull request is squash merged by the executor', { todo: TODO });
  it('pushes to the default branch upload a FOSSA license scan', { todo: TODO });
});
