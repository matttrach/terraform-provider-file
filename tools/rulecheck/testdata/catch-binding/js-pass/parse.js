export function parse(text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`invalid JSON: ${err.message}`, { cause: err });
  }
}

// Promise#catch is a method call, not a catch clause.
export function settle(promise) {
  return promise.catch((err) => ({ error: err.message }));
}

// The word catch in strings and comments is ignored: "} catch {"
export const note = 'try { x() } catch { }';
