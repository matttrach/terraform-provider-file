import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as product from '../../../.github/workflows/scripts/lib/copilot-tally.js';
import * as tally from '../lib/tally.js';

// The verdict rules are tested with the product (.github/workflows/scripts/tests/small/copilot-tally.test.js).
test('lib/tally.js re-exports the product verdict rules unchanged', () => {
  assert.deepEqual(Object.keys(tally).sort(), ['VERDICTS', 'isCopilot', 'tallyThreads', 'verdictOf']);
  for (const [name, value] of Object.entries(tally)) {
    assert.equal(value, product[name], name);
  }
});
