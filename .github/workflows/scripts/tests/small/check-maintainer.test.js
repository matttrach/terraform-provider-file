import test from 'node:test';
import assert from 'node:assert';

/**
 * Builds a fake `core` that records logs, outputs and failures.
 * @returns {{ core: object, logs: string[], outputs: Record<string, unknown>, failures: string[] }}
 */
function fakeCore() {
  const logs = [];
  const outputs = {};
  const failures = [];
  const core = {
    info: (msg) => logs.push(msg),
    warning: (msg) => logs.push(msg),
    setFailed: (msg) => failures.push(msg),
    setOutput: (key, val) => {
      outputs[key] = val;
    },
  };
  return { core, logs, outputs, failures };
}

/**
 * Builds a fake `github` whose permission lookup answers from a login -> permission map.
 * A login missing from the map gets a 404, as the API does for an unknown user.
 * @param {Record<string, string>} permissions - Permission per login
 * @returns {{ github: object, calls: object[] }}
 */
function fakeGithub(permissions) {
  const calls = [];
  const github = {
    rest: {
      repos: {
        getCollaboratorPermissionLevel: async (params) => {
          calls.push(params);
          if (!(params.username in permissions)) {
            throw Object.assign(new Error('Not Found'), { status: 404 });
          }
          return { data: { permission: permissions[params.username] } };
        },
      },
    },
  };
  return { github, calls };
}

const repo = { owner: 'rancher', repo: 'example' };

test('check-maintainer.js tests', async (t) => {
  const { default: checkMaintainer, actorsToCheck } = await import('../../check-maintainer.js');

  await t.test('passes when the actor is a repository admin', async () => {
    const { core, logs, outputs, failures } = fakeCore();
    const { github, calls } = fakeGithub({ octocat: 'admin' });
    await checkMaintainer({ github, context: { actor: 'octocat', repo }, core, process: { env: {} } });

    assert.deepStrictEqual(failures, []);
    assert.strictEqual(outputs['is_maintainer'], true);
    assert.deepStrictEqual(calls, [{ owner: 'rancher', repo: 'example', username: 'octocat' }]);
    assert.ok(logs.includes('Actor: octocat, Permission: admin, Is Maintainer: true'));
  });

  await t.test('fails the step for every role below admin', async () => {
    for (const permission of ['write', 'read', 'none']) {
      const { core, outputs, failures } = fakeCore();
      const { github } = fakeGithub({ octocat: permission });
      await checkMaintainer({ github, context: { actor: 'octocat', repo }, core, process: { env: {} } });

      assert.strictEqual(outputs['is_maintainer'], false, permission);
      assert.strictEqual(failures.length, 1, permission);
      assert.match(failures[0], /octocat must be an admin of rancher\/example/, permission);
    }
  });

  await t.test('fails the step when the permission lookup fails', async () => {
    const { core, outputs, failures } = fakeCore();
    const { github } = fakeGithub({});
    await checkMaintainer({ github, context: { actor: 'ghost', repo }, core, process: { env: {} } });

    assert.strictEqual(outputs['is_maintainer'], false);
    assert.strictEqual(failures.length, 1);
    assert.match(failures[0], /^Error checking maintainer status: Not Found$/);
  });

  await t.test('a non-admin cannot re-run an admin release', async () => {
    const { core, outputs, failures } = fakeCore();
    const { github, calls } = fakeGithub({ octocat: 'admin', writer: 'write' });
    await checkMaintainer({
      github,
      context: { actor: 'octocat', repo },
      core,
      process: { env: { GITHUB_TRIGGERING_ACTOR: 'writer' } },
    });

    assert.strictEqual(outputs['is_maintainer'], false);
    assert.deepStrictEqual(
      calls.map((c) => c.username),
      ['octocat', 'writer'],
    );
    assert.match(failures[0], /writer must be an admin/);
  });

  await t.test('passes a re-run when both actors are admins', async () => {
    const { core, outputs, failures } = fakeCore();
    const { github } = fakeGithub({ octocat: 'admin', hubot: 'admin' });
    await checkMaintainer({
      github,
      context: { actor: 'octocat', repo },
      core,
      process: { env: { GITHUB_TRIGGERING_ACTOR: 'hubot' } },
    });

    assert.deepStrictEqual(failures, []);
    assert.strictEqual(outputs['is_maintainer'], true);
  });

  await t.test('fails the step when the actor is unknown', async () => {
    const { core, outputs, failures } = fakeCore();
    const { github, calls } = fakeGithub({});
    await checkMaintainer({ github, context: { repo }, core, process: { env: {} } });

    assert.strictEqual(outputs['is_maintainer'], false);
    assert.deepStrictEqual(calls, []);
    assert.match(failures[0], /the workflow actor is unknown/);
  });

  await t.test('actorsToCheck checks a repeated login once', () => {
    assert.deepStrictEqual(actorsToCheck({ actor: 'octocat' }, { env: { GITHUB_TRIGGERING_ACTOR: 'octocat' } }), [
      'octocat',
    ]);
    assert.deepStrictEqual(actorsToCheck({ actor: 'octocat' }, { env: { GITHUB_TRIGGERING_ACTOR: '' } }), ['octocat']);
  });
});
