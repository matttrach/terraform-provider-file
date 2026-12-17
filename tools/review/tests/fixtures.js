/**
 * A fake command runner that answers git subcommands from a table (keyed by the joined arguments)
 * and records the calls. Unknown subcommands fail like git does.
 * @param {Record<string, string>} answers
 */
export function fakeGit(answers) {
  const calls = [];
  const run = async (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd });
    const answer = answers[args.join(' ')];
    if (answer === undefined) {
      return { code: 128, stdout: '', stderr: `fatal: unexpected ${args.join(' ')}\n` };
    }
    return { code: 0, stdout: answer, stderr: '' };
  };
  return { run, calls };
}
