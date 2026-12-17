import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';

/**
 * Runs a command without a shell and collects its output. Resolves with the exit status for any
 * exit code; rejects only if the process cannot be started.
 * @param {string} command
 * @param {string[]} args
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.input] - Written to the child's stdin, which is otherwise closed
 * @param {(text: string) => void} [options.onStdout] - Receives stdout as it arrives
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => {
      stdout.push(chunk);
      options.onStdout?.(chunk.toString('utf8'));
    });
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', (err) => reject(new Error(`failed to start ${command}: ${err.message}`, { cause: err })));
    child.on('close', (code) => {
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
    if (options.input !== undefined) {
      // A child that exits without reading all of its input closes the pipe (EPIPE). Its exit status
      // is what matters, so the write error is only noted in stderr.
      child.stdin.on('error', (err) => stderr.push(Buffer.from(`(stdin: ${err.code})\n`)));
      child.stdin.end(options.input);
    }
  });
}
