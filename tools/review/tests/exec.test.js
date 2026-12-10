import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { runCommand } from '../lib/exec.js';

const node = process.execPath;

describe('runCommand', () => {
  test('collects output and the exit code without a shell', async () => {
    const result = await runCommand(node, [
      '-e',
      'process.stdout.write("out $HOME"); process.stderr.write("err"); process.exit(3)',
    ]);
    assert.deepEqual(result, { code: 3, stdout: 'out $HOME', stderr: 'err' });
  });

  test('passes the working directory, environment and stdin, and streams stdout', async () => {
    const chunks = [];
    const result = await runCommand(
      node,
      ['-e', 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(process.cwd(),process.env.X,s))'],
      { cwd: '/', env: { X: 'y' }, input: 'hello', onStdout: (text) => chunks.push(text) },
    );
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '/ y hello\n');
    assert.equal(chunks.join(''), result.stdout);
  });

  test('tolerates a child that exits without reading its input', async () => {
    const result = await runCommand(node, ['-e', 'process.exit(0)'], { input: 'x'.repeat(4 * 1024 * 1024) });
    assert.equal(result.code, 0);
    assert.match(result.stderr, /^\(stdin: E[A-Z]+\)\n$/);
  });

  test('rejects when the command cannot start', async () => {
    await assert.rejects(runCommand('/nonexistent/review-cmd', []), /failed to start \/nonexistent\/review-cmd/);
  });
});
