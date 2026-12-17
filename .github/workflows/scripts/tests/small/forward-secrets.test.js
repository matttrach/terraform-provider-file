import test from 'node:test';
import assert from 'node:assert';
import forwardSecrets, { selectSecrets } from '../../forward-secrets.js';

/** Fake github-script `core` that records what the script does. */
function fakeCore() {
  const calls = { exported: {}, masked: [], warnings: [], failed: null, info: [] };
  return {
    calls,
    core: {
      exportVariable: (name, value) => {
        calls.exported[name] = value;
      },
      setSecret: (value) => calls.masked.push(value),
      warning: (msg) => calls.warnings.push(msg),
      info: (msg) => calls.info.push(msg),
      setFailed: (msg) => {
        calls.failed = msg;
      },
    },
  };
}

async function runScript(env) {
  const { core, calls } = fakeCore();
  forwardSecrets({ core, process: { env } });
  return calls;
}

const SECRETS = JSON.stringify({ ZONE: 'zone.example', OTHER: 'do-not-forward', github_token: 'ghs_x' });

test('forward-secrets.js', async (t) => {
  await t.test('exports and masks only the listed secrets', async () => {
    const calls = await runScript({ CI_SECRETS_JSON: SECRETS, CI_FORWARD_SECRETS: 'ZONE' });
    assert.strictEqual(calls.failed, null);
    assert.deepStrictEqual(calls.exported, { ZONE: 'zone.example' });
    assert.deepStrictEqual(calls.masked, ['zone.example']);
  });

  await t.test('exports missing secrets as empty values with a warning', async () => {
    const calls = await runScript({ CI_SECRETS_JSON: SECRETS, CI_FORWARD_SECRETS: 'ZONE, MISSING' });
    assert.deepStrictEqual(calls.exported, { ZONE: 'zone.example', MISSING: '' });
    assert.match(calls.warnings.join('\n'), /secret 'MISSING' is not set/);
    assert.deepStrictEqual(calls.masked, ['zone.example'], 'empty values are not masked');
  });

  await t.test('an empty allowlist exports nothing', async () => {
    const calls = await runScript({ CI_SECRETS_JSON: SECRETS, CI_FORWARD_SECRETS: '' });
    assert.strictEqual(calls.failed, null);
    assert.deepStrictEqual(calls.exported, {});
  });

  await t.test('refuses reserved and malformed names and exports nothing', async () => {
    for (const name of [
      'GITHUB_TOKEN',
      'ACTIONS_RUNTIME_TOKEN',
      'RUNNER_TEMP',
      'CI_RUN_ID',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_SESSION_TOKEN',
      'AWS_REGION',
      'AWS_DEFAULT_REGION',
      'AWS_ENDPOINT_URL',
      'MAKEFLAGS',
      'MAKEFILES',
      'lower',
      '$(id)',
    ]) {
      const calls = await runScript({ CI_SECRETS_JSON: SECRETS, CI_FORWARD_SECRETS: `ZONE ${name}` });
      assert.match(calls.failed ?? '', /CI_FORWARD_SECRETS/, name);
      assert.deepStrictEqual(calls.exported, {}, name);
    }
  });

  await t.test('rejects invalid JSON without echoing it', async () => {
    const calls = await runScript({ CI_SECRETS_JSON: '{"ZONE": "s3cr3t-value', CI_FORWARD_SECRETS: 'ZONE' });
    assert.strictEqual(calls.failed, 'CI_SECRETS_JSON is not valid JSON (SyntaxError)');
    assert.throws(() => selectSecrets('["s3cr3t"]', 'ZONE'), /must be a JSON object/);
  });

  await t.test('selectSecrets converts values to strings', () => {
    assert.deepStrictEqual(selectSecrets('{"N": 5}', 'N'), { selected: { N: '5' }, missing: [] });
    assert.deepStrictEqual(selectSecrets('', 'A'), { selected: { A: '' }, missing: ['A'] });
  });
});
