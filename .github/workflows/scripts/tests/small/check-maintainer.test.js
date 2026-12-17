import test from 'node:test';
import assert from 'node:assert';

test('check-maintainer.js tests', async (t) => {
  const { default: checkMaintainer } = await import('../../check-maintainer.js');

  await t.test('returns true when actor is in maintainers list', async () => {
    const coreLogs = [];
    const outputs = {};
    const core = {
      info: (msg) => coreLogs.push(msg),
      setFailed: (msg) => {
        throw new Error(msg);
      },
      setOutput: (key, val) => {
        outputs[key] = val;
      },
    };
    const context = {
      actor: 'octocat',
    };
    const localProcess = {
      env: {
        RELEASE_MAINTAINERS: '["octocat", "another_maintainer"]',
      },
    };

    await checkMaintainer({
      github: {},
      context,
      core,
      process: localProcess,
    });

    assert.strictEqual(outputs['is_maintainer'], true);
    assert.ok(coreLogs.includes('Actor: octocat, Is Maintainer: true'));
  });

  await t.test('returns false when actor is not in maintainers list', async () => {
    const coreLogs = [];
    const outputs = {};
    const core = {
      info: (msg) => coreLogs.push(msg),
      setFailed: (msg) => {
        throw new Error(msg);
      },
      setOutput: (key, val) => {
        outputs[key] = val;
      },
    };
    const context = {
      actor: 'external_user',
    };
    const localProcess = {
      env: {
        RELEASE_MAINTAINERS: '["octocat"]',
      },
    };

    await checkMaintainer({
      github: {},
      context,
      core,
      process: localProcess,
    });

    assert.strictEqual(outputs['is_maintainer'], false);
    assert.ok(coreLogs.includes('Actor: external_user, Is Maintainer: false'));
  });

  await t.test('fails when RELEASE_MAINTAINERS is missing', async () => {
    const failedMessages = [];
    const outputs = {};
    const core = {
      info: () => {},
      setFailed: (msg) => failedMessages.push(msg),
      setOutput: (key, val) => {
        outputs[key] = val;
      },
    };
    const context = { actor: 'octocat' };
    const localProcess = { env: {} };

    await checkMaintainer({
      github: {},
      context,
      core,
      process: localProcess,
    });

    assert.strictEqual(outputs['is_maintainer'], false);
    assert.strictEqual(failedMessages.length, 1);
    assert.ok(failedMessages[0].includes('RELEASE_MAINTAINERS is empty'));
  });

  await t.test('accepts a comma or space separated list from ci-config', async () => {
    for (const list of ['someone, octocat', 'someone octocat', 'octocat']) {
      const outputs = {};
      const core = {
        info: () => {},
        warning: () => {},
        setFailed: (msg) => {
          throw new Error(msg);
        },
        setOutput: (key, val) => {
          outputs[key] = val;
        },
      };
      await checkMaintainer({
        github: {},
        context: { actor: 'octocat' },
        core,
        process: { env: { RELEASE_MAINTAINERS: list } },
      });
      assert.strictEqual(outputs['is_maintainer'], true, list);
    }
  });

  await t.test('does not match a login that is only a substring of a maintainer', async () => {
    const outputs = {};
    const core = {
      info: () => {},
      warning: () => {},
      setFailed: (msg) => {
        throw new Error(msg);
      },
      setOutput: (key, val) => {
        outputs[key] = val;
      },
    };
    await checkMaintainer({
      github: {},
      context: { actor: 'octo' },
      core,
      process: { env: { RELEASE_MAINTAINERS: 'octocat' } },
    });
    assert.strictEqual(outputs['is_maintainer'], false);
  });

  await t.test('compares the raw login so bot suffixes are not stripped', async () => {
    const cases = [
      { actor: 'foobot[bot]', list: 'foobot', expected: false },
      { actor: 'foo[bot]', list: 'foobot', expected: false },
      { actor: 'foo[bot]', list: '["foo[bot]"]', expected: true },
    ];
    for (const { actor, list, expected } of cases) {
      const outputs = {};
      const core = {
        info: () => {},
        warning: () => {},
        setFailed: (msg) => {
          throw new Error(msg);
        },
        setOutput: (key, val) => {
          outputs[key] = val;
        },
      };
      await checkMaintainer({
        github: {},
        context: { actor },
        core,
        process: { env: { RELEASE_MAINTAINERS: list } },
      });
      assert.strictEqual(outputs['is_maintainer'], expected, `${actor} vs ${list}`);
    }
  });

  await t.test('malformed JSON warns and matches nobody', async () => {
    const warnings = [];
    const outputs = {};
    const core = {
      info: () => {},
      warning: (msg) => warnings.push(msg),
      setFailed: (msg) => {
        throw new Error(msg);
      },
      setOutput: (key, val) => {
        outputs[key] = val;
      },
    };
    await checkMaintainer({
      github: {},
      context: { actor: 'octocat' },
      core,
      process: { env: { RELEASE_MAINTAINERS: '["octocat",' } },
    });
    assert.strictEqual(outputs['is_maintainer'], false);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /^Failed to parse RELEASE_MAINTAINERS JSON: /);
  });

  await t.test('parseMaintainers trims JSON entries and drops empty ones', async () => {
    const { parseMaintainers } = await import('../../check-maintainer.js');
    assert.deepStrictEqual(await parseMaintainers(' [" alice ", "", 7] ', { warning: () => {} }), ['alice', '7']);
  });
});
