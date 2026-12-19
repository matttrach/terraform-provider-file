import test from 'node:test';
import assert from 'node:assert';

test('create-push-tag.js tests', async (t) => {
  const { default: createPushTag } = await import('../../create-push-tag.js');

  await t.test('direct tag creation: tag does not exist, CREATE_REF is true', async () => {
    const outputs = {};
    const createdRefs = [];
    const core = {
      info: () => {},
      setOutput: (key, val) => {
        outputs[key] = val;
      },
      setFailed: (msg) => {
        throw new Error(msg);
      },
    };
    const context = {
      sha: 'abcdef1234567890',
      repo: { owner: 'example-org', repo: 'example-repo' },
    };
    const localProcess = {
      env: {
        TAG: 'v1.2.3',
        CREATE_REF: 'true',
      },
    };
    const github = {
      rest: {
        git: {
          getRef: async () => {
            // Simulate 404 Tag not found
            const err = new Error('Not Found');
            err.status = 404;
            throw err;
          },
          createRef: async ({ owner, repo, ref, sha }) => {
            createdRefs.push({ owner, repo, ref, sha });
            return {};
          },
        },
      },
    };

    await createPushTag({ github, context, core, process: localProcess });

    assert.strictEqual(outputs.tag, 'v1.2.3');
    assert.strictEqual(createdRefs.length, 1);
    assert.strictEqual(createdRefs[0].ref, 'refs/tags/v1.2.3');
    assert.strictEqual(createdRefs[0].sha, 'abcdef1234567890');
  });

  await t.test('direct tag creation: tag exists with matching SHA, proceeds gracefully', async () => {
    const outputs = {};
    const core = {
      info: () => {},
      setOutput: (key, val) => {
        outputs[key] = val;
      },
      setFailed: (msg) => {
        throw new Error(msg);
      },
    };
    const context = {
      sha: 'abcdef1234567890',
      repo: { owner: 'example-org', repo: 'example-repo' },
    };
    const localProcess = {
      env: {
        TAG: 'v1.2.3',
        CREATE_REF: 'true',
      },
    };
    const github = {
      rest: {
        git: {
          getRef: async ({ ref }) => {
            assert.strictEqual(ref, 'tags/v1.2.3');
            return {
              data: {
                object: {
                  type: 'commit',
                  sha: 'abcdef1234567890',
                },
              },
            };
          },
        },
      },
    };

    await createPushTag({ github, context, core, process: localProcess });

    assert.strictEqual(outputs.tag, 'v1.2.3');
  });

  await t.test('direct tag creation: tag exists with mismatch SHA, fails', async () => {
    let failedMsg = '';
    const core = {
      info: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedMsg = msg;
      },
    };
    const context = {
      sha: 'abcdef1234567890',
      repo: { owner: 'example-org', repo: 'example-repo' },
    };
    const localProcess = {
      env: {
        TAG: 'v1.2.3',
        CREATE_REF: 'true',
      },
    };
    const github = {
      rest: {
        git: {
          getRef: async () => {
            return {
              data: {
                object: {
                  type: 'commit',
                  sha: 'different_sha_here',
                },
              },
            };
          },
        },
      },
    };

    await createPushTag({ github, context, core, process: localProcess });

    assert.ok(failedMsg.includes('Mismatch!'));
  });

  await t.test('calculate RC tag: calculates next RC based on existing tags and creates it', async () => {
    const outputs = {};
    const createdRefs = [];
    const core = {
      info: () => {},
      setOutput: (key, val) => {
        outputs[key] = val;
      },
      setFailed: (msg) => {
        throw new Error(msg);
      },
    };
    const context = {
      sha: 'abcdef1234567890',
      repo: { owner: 'example-org', repo: 'example-repo' },
    };
    const localProcess = {
      env: {
        CALCULATE_NEXT_RC: 'true',
        TARGET_VERSION: 'v1.2.3',
        CREATE_REF: 'true',
      },
    };

    const tagsList = [{ name: 'v1.2.3-rc.0' }, { name: 'v1.2.3-rc.1' }, { name: 'v1.1.0' }];

    const github = {
      paginate: async () => {
        return tagsList;
      },
      rest: {
        repos: {
          listTags: () => {},
        },
        git: {
          getRef: async () => {
            // Calculated tag is v1.2.3-rc.2. It shouldn't exist, so getRef 404s.
            const err = new Error('Not Found');
            err.status = 404;
            throw err;
          },
          createRef: async ({ ref, sha }) => {
            createdRefs.push({ ref, sha });
            return {};
          },
        },
      },
    };

    await createPushTag({ github, context, core, process: localProcess });

    assert.strictEqual(outputs.rc_tag, 'v1.2.3-rc.2');
    assert.strictEqual(outputs.tag, 'v1.2.3-rc.2');
    assert.strictEqual(createdRefs.length, 1);
    assert.strictEqual(createdRefs[0].ref, 'refs/tags/v1.2.3-rc.2');
    assert.strictEqual(createdRefs[0].sha, 'abcdef1234567890');
  });

  /**
   * A github stub whose tag is missing at the pre-check, whose createRef answers 422 "Reference
   * already exists" (an earlier attempt's lost response) and whose tag then points to `remoteSha`.
   */
  const alreadyCreatedGithub = (remoteSha) => {
    let lookups = 0;
    return {
      rest: {
        git: {
          getRef: async () => {
            lookups += 1;
            if (lookups === 1) {
              throw Object.assign(new Error('Not Found'), { status: 404 });
            }
            return { data: { object: { type: 'commit', sha: remoteSha } } };
          },
          createRef: async () => {
            throw Object.assign(new Error('Reference already exists'), { status: 422 });
          },
        },
      },
    };
  };

  await t.test('direct tag creation: 422 on createRef with the requested SHA succeeds', async () => {
    const outputs = {};
    const core = {
      info: () => {},
      setOutput: (key, val) => {
        outputs[key] = val;
      },
      setFailed: (msg) => {
        throw new Error(msg);
      },
    };
    const context = { sha: 'abcdef1234567890', repo: { owner: 'example-org', repo: 'example-repo' } };
    const localProcess = { env: { TAG: 'v1.2.3', CREATE_REF: 'true' } };

    await createPushTag({ github: alreadyCreatedGithub('abcdef1234567890'), context, core, process: localProcess });

    assert.strictEqual(outputs.tag, 'v1.2.3');
  });

  await t.test('direct tag creation: 422 on createRef with another SHA fails', async () => {
    let failedMsg = '';
    const core = {
      info: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedMsg = msg;
      },
    };
    const context = { sha: 'abcdef1234567890', repo: { owner: 'example-org', repo: 'example-repo' } };
    const localProcess = { env: { TAG: 'v1.2.3', CREATE_REF: 'true' } };

    await createPushTag({ github: alreadyCreatedGithub('different_sha_here'), context, core, process: localProcess });

    assert.match(failedMsg, /Reference already exists.*different_sha_here.*Mismatch!/);
  });

  /** A github stub whose tag is annotated: getRef returns the tag object, getTag its commit. */
  const annotatedTagGithub = (commitSha, tagLookups) => ({
    rest: {
      git: {
        getRef: async () => ({ data: { object: { type: 'tag', sha: 'tag-object-sha' } } }),
        getTag: async (params) => {
          tagLookups.push(params);
          return { data: { object: { type: 'commit', sha: commitSha } } };
        },
        createRef: async () => {
          throw new Error('createRef must not be called for an existing tag');
        },
      },
    },
  });

  await t.test('direct tag creation: annotated tag is peeled to its commit SHA and matches', async () => {
    const outputs = {};
    const infos = [];
    const tagLookups = [];
    const core = {
      info: (msg) => infos.push(msg),
      setOutput: (key, val) => {
        outputs[key] = val;
      },
      setFailed: (msg) => {
        throw new Error(msg);
      },
    };
    const context = { sha: 'abcdef1234567890', repo: { owner: 'example-org', repo: 'example-repo' } };
    const localProcess = { env: { TAG: 'v1.2.3', CREATE_REF: 'true' } };

    await createPushTag({
      github: annotatedTagGithub('abcdef1234567890', tagLookups),
      context,
      core,
      process: localProcess,
    });

    assert.deepStrictEqual(tagLookups, [{ owner: 'example-org', repo: 'example-repo', tag_sha: 'tag-object-sha' }]);
    assert.ok(infos.includes('Tag v1.2.3 is annotated. Fetching target commit SHA...'));
    assert.ok(infos.includes('Tag v1.2.3 already exists on remote pointing to SHA abcdef1234567890.'));
    assert.strictEqual(outputs.tag, 'v1.2.3');
  });

  await t.test('direct tag creation: annotated tag pointing at another commit fails', async () => {
    let failedMsg = '';
    const core = {
      info: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedMsg = msg;
      },
    };
    const context = { sha: 'abcdef1234567890', repo: { owner: 'example-org', repo: 'example-repo' } };
    const localProcess = { env: { TAG: 'v1.2.3', CREATE_REF: 'true' } };

    await createPushTag({ github: annotatedTagGithub('different_sha_here', []), context, core, process: localProcess });

    assert.match(failedMsg, /pointing to SHA different_sha_here, but requested SHA is abcdef1234567890\. Mismatch!/);
  });

  await t.test('direct tag creation: a non-404 tag lookup error fails without creating the tag', async () => {
    let failedMsg = '';
    let createCalls = 0;
    const core = {
      info: () => {},
      warning: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedMsg = msg;
      },
    };
    const context = { sha: 'abcdef1234567890', repo: { owner: 'example-org', repo: 'example-repo' } };
    const localProcess = { env: { TAG: 'v1.2.3', CREATE_REF: 'true' } };
    const github = {
      rest: {
        git: {
          // 401 is not retryable, so withRetry rethrows it at once without waiting.
          getRef: async () => {
            throw Object.assign(new Error('Bad credentials'), { status: 401 });
          },
          createRef: async () => {
            createCalls += 1;
            return {};
          },
        },
      },
    };

    await createPushTag({ github, context, core, process: localProcess });

    assert.strictEqual(failedMsg, 'Failed to create tag: Bad credentials');
    assert.strictEqual(createCalls, 0);
  });

  /** A core stub that records infos, outputs and the failure message instead of throwing. */
  const recordingCore = () => {
    const rec = { infos: [], outputs: {}, failedMsg: '' };
    rec.core = {
      info: (msg) => rec.infos.push(msg),
      warning: () => {},
      setOutput: (key, val) => {
        rec.outputs[key] = val;
      },
      setFailed: (msg) => {
        rec.failedMsg = msg;
      },
    };
    return rec;
  };
  const repoContext = { sha: 'abcdef1234567890', repo: { owner: 'example-org', repo: 'example-repo' } };
  const missingTagGithub = (createRef) => ({
    rest: {
      git: {
        getRef: async () => {
          throw Object.assign(new Error('Not Found'), { status: 404 });
        },
        createRef,
      },
    },
  });

  await t.test('calculate RC tag: fails when TARGET_VERSION is missing', async () => {
    const rec = recordingCore();

    await createPushTag({
      github: {},
      context: repoContext,
      core: rec.core,
      process: { env: { CALCULATE_NEXT_RC: 'true' } },
    });

    assert.strictEqual(
      rec.failedMsg,
      'Failed to create tag: TARGET_VERSION environment variable is required when CALCULATE_NEXT_RC is true',
    );
  });

  await t.test('direct tag creation: fails when neither TAG nor VERSION is set', async () => {
    const rec = recordingCore();

    await createPushTag({ github: {}, context: repoContext, core: rec.core, process: { env: {} } });

    assert.strictEqual(
      rec.failedMsg,
      'Failed to create tag: Either TAG, VERSION, or CALCULATE_NEXT_RC environment variable must be specified',
    );
  });

  await t.test('calculate RC tag: fails when the calculated tag already exists', async () => {
    const rec = recordingCore();
    const github = {
      paginate: async () => [{ name: 'v2.0.0-rc.x' }, { name: 'v1.0.0' }],
      rest: {
        repos: { listTags: () => {} },
        git: {
          getRef: async ({ ref }) => {
            assert.strictEqual(ref, 'tags/v2.0.0-rc.0');
            return { data: { object: { type: 'commit', sha: 'fedcba0987654321' } } };
          },
        },
      },
    };

    await createPushTag({
      github,
      context: repoContext,
      core: rec.core,
      process: { env: { CALCULATE_NEXT_RC: 'true', TARGET_VERSION: '2.0.0', SHA: 'fedcba0987654321' } },
    });

    assert.strictEqual(
      rec.failedMsg,
      'Failed to create tag: Calculated RC tag v2.0.0-rc.0 already exists on remote. This should not happen.',
    );
  });

  await t.test('direct tag creation: a non-422 createRef error fails', async () => {
    const rec = recordingCore();
    const github = missingTagGithub(async () => {
      throw Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
    });

    await createPushTag({
      github,
      context: repoContext,
      core: rec.core,
      process: { env: { TAG: 'v1.2.3', CREATE_REF: 'true' } },
    });

    assert.strictEqual(rec.failedMsg, 'Failed to create tag: Resource not accessible by integration');
  });

  await t.test('direct tag creation: 422 on createRef with no remote tag reports (none)', async () => {
    const rec = recordingCore();
    const github = missingTagGithub(async () => {
      throw Object.assign(new Error('Reference already exists'), { status: 422 });
    });

    await createPushTag({
      github,
      context: repoContext,
      core: rec.core,
      process: { env: { TAG: 'v1.2.3', CREATE_REF: 'true' } },
    });

    assert.match(rec.failedMsg, /remote tag points to SHA \(none\), but requested SHA is abcdef1234567890/);
  });

  await t.test('direct tag creation: skips creation when CREATE_REF is not true', async () => {
    const rec = recordingCore();
    const github = missingTagGithub(async () => {
      throw new Error('createRef must not be called when CREATE_REF is not true');
    });

    await createPushTag({ github, context: repoContext, core: rec.core, process: { env: { VERSION: '1.2.3' } } });

    assert.strictEqual(rec.failedMsg, '');
    assert.strictEqual(rec.outputs.tag, 'v1.2.3');
    assert.strictEqual(rec.outputs.rc_tag, undefined);
    assert.ok(
      rec.infos.includes('Tag v1.2.3 does not exist on remote and CREATE_REF is not true. Skipping tag creation.'),
    );
  });

  await t.test('direct tag creation: an existing tag without a requested SHA is accepted', async () => {
    const rec = recordingCore();
    const github = {
      rest: { git: { getRef: async () => ({ data: { object: { type: 'commit', sha: 'fedcba0987654321' } } }) } },
    };

    await createPushTag({
      github,
      context: { repo: repoContext.repo },
      core: rec.core,
      process: { env: { TAG: 'v1.2.3' } },
    });

    assert.strictEqual(rec.failedMsg, '');
    assert.strictEqual(rec.outputs.tag, 'v1.2.3');
  });
});
