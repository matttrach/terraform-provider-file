import helper from './lib/with-retry.js';
import { withRetry as fromPackage } from 'retry-lib';
import { withRetry } from './not-the-helper.js';

// Only the approved name imported from the helper source or a copy is the approved helper.
export function viaWrongModule(url) {
  return withRetry(() => fetch(url)); // want: remote-call-retry
}

export function viaPackage(url) {
  return fromPackage(() => fetch(url)); // want: remote-call-retry
}

export function viaDefaultImport(url) {
  return helper(() => fetch(url)); // want: remote-call-retry
}
