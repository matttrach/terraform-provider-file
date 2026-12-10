/**
 * Minimal, dependency-free glob matching used for rule scopes.
 *
 * Supported syntax (matched against forward-slash relative paths):
 * - `**` matches any number of path segments (including none) when used as `** /` or at the end
 * - `*` matches any characters except `/`
 * - `?` matches one character except `/`
 * - `{a,b}` matches any of the literal alternatives
 */

const REGEX_SPECIAL = /[.+^$()|[\]\\]/g;

function escapeLiteral(text) {
  return text.replace(REGEX_SPECIAL, '\\$&');
}

/**
 * Converts a glob pattern into an anchored regular expression.
 * @param {string} glob
 * @returns {RegExp}
 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else {
        re += '.*';
      }
    } else if (c === '*') {
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '{' && glob.indexOf('}', i) > i) {
      const end = glob.indexOf('}', i);
      re += `(?:${glob
        .slice(i + 1, end)
        .split(',')
        .map(escapeLiteral)
        .join('|')})`;
      i = end;
    } else {
      re += escapeLiteral(c);
    }
  }
  return new RegExp(`^${re}$`);
}

/**
 * Builds a predicate that reports whether a relative path matches any of the patterns.
 * @param {string[]} patterns
 * @returns {(relPath: string) => boolean}
 */
export function createMatcher(patterns) {
  const regexes = patterns.map(globToRegExp);
  return (relPath) => regexes.some((re) => re.test(relPath));
}
