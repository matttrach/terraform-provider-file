export function covered(n) {
  return n + 1;
}

export function neverCalled(n) {
  // want-above: no-untested-code
  return n * 2;
}

export function abs(n) {
  // want-above: no-untested-code
  if (n < 0) {
    return -n;
  }
  return n;
}

export function increment(items) {
  // want-above: no-untested-code
  return items.map((x) => x + 1);
}
