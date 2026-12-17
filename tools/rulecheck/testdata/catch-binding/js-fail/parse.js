export function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    // want-above: catch-binding
    return null;
  }
}

export function message(fn) {
  try {
    return fn();
  } catch ({ message: text }) {
    // want-above: catch-binding
    return text;
  }
}

try {
  parse('{}');
} catch {
  // want-above: catch-binding
}
