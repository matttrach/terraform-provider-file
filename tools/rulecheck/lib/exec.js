import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';

/**
 * Runs a command without a shell and collects its output. Resolves with the exit status for any
 * exit code; rejects only if the process cannot be started.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, input?: string }} [options]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', (err) => reject(new Error(`failed to start ${command}: ${err.message}`, { cause: err })));
    child.on('close', (code) => {
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
    // A child that exits without reading all of its input closes the pipe (EPIPE). Its exit status
    // is what matters, so the write error is only noted in stderr instead of crashing the process.
    child.stdin.on('error', (err) => stderr.push(Buffer.from(`(stdin: ${err.code})\n`)));
    child.stdin.end(options.input ?? '');
  });
}

/**
 * Returns the last `maxLines` lines of a command's combined output for error messages.
 * @param {{ stdout: string, stderr: string }} result
 * @param {number} [maxLines]
 * @returns {string}
 */
export function outputTail(result, maxLines = 40) {
  const lines = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n').split('\n');
  return lines.slice(-maxLines).join('\n');
}
