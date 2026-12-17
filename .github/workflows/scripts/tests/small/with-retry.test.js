import { describe } from 'node:test';
import * as helper from '../../lib/with-retry.js';
import { withRetrySuite } from './with-retry.suite.js';

describe('lib/with-retry.js', () => {
  withRetrySuite(helper);
});
