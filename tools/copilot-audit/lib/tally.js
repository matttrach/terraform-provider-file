// The verdict rules are shared with the merge gate, so they live in the CI product, which every
// host repository carries; the product never imports from tools/.
export { VERDICTS, isCopilot, tallyThreads, verdictOf } from '../../../.github/workflows/scripts/lib/copilot-tally.js';
