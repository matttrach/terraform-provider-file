export function abs(n) {
  if (n < 0) {
    return -n;
  }
  return n;
}

export function increment(items) {
  return items.map((x) => x + 1);
}

export const PRECISION = 2;
