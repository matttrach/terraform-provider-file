import test from 'node:test';
import assert from 'node:assert';
import { blankNonCode } from '../../check-catch.js';

/** `src` with each of the `parts` replaced by spaces (newlines kept). */
function blanked(src, parts) {
  let out = src;
  for (const part of parts) {
    out = out.replace(part, () => part.replace(/[^\n]/g, ' '));
  }
  return out;
}

test('blankNonCode leaves only code to scan', async (t) => {
  const cases = [
    {
      name: 'a // inside a string is not a comment',
      src: "const u = 'https://x.test'; try {} catch {}",
      parts: ["'https://x.test'"],
    },
    {
      name: 'a quote inside a comment does not open a string',
      src: "// it's fine\ncatch {}",
      parts: ["// it's fine"],
    },
    {
      name: 'block comments, double quotes and templates keep their newlines',
      src: '/* a\nb */ "c\\"d" `e\nf` catch',
      parts: ['/* a\nb */', '"c\\"d"', '`e\nf`'],
    },
    {
      name: 'a regex literal with a quote, an escaped slash and a class is blanked',
      src: "x = /it's \\/ [/]/g; catch",
      parts: ["/it's \\/ [/]/g"],
    },
    {
      name: 'a regex after return is blanked',
      src: "return /'/.test(s)",
      parts: ["/'/"],
    },
    {
      name: 'a slash after an operand is a division',
      src: "a / b / 'c'",
      parts: ["'c'"],
    },
    {
      name: 'a regex after the ) of an if, while, for or with head is blanked',
      src: 'if (ok) /catch/.test(s);\nwhile (a(b)) /x/;\nfor (;;) /y/;\nwith (o) /z/;',
      parts: ['/catch/', '/x/', '/y/', '/z/'],
    },
    {
      name: 'a slash after the ) of a call or a group is a division',
      src: "if (f(x) / 2 / 'c') (a) / b / 'd'",
      parts: ["'c'", "'d'"],
    },
    {
      name: 'an unterminated string ends at the line break',
      src: "'open\ncatch {}",
      parts: ["'open"],
    },
    {
      name: 'an unterminated template runs to the end of the file',
      src: 'x = `open\ncatch {}',
      parts: ['`open\ncatch {}'],
    },
    {
      name: 'an unterminated regex ends at the line break or the end of the file',
      src: 'x = /open\ncatch {} = /tail',
      parts: ['/open', '/tail'],
    },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      assert.strictEqual(blankNonCode(c.src), blanked(c.src, c.parts));
    });
  }
});
