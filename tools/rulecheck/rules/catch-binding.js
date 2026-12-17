import { createOrdinals, makeFinding } from '../lib/findings.js';

export const id = 'catch-binding';

export const description =
  'Every catch clause must bind the error to a single identifier, e.g. `catch (err)`, so errors are never silently discarded.';

export const languages = ['js'];

/**
 * @param {import('../lib/runner.js').RuleContext} ctx
 * @returns {Promise<import('../lib/findings.js').Finding[]>}
 */
export async function check(ctx) {
  const findings = [];
  for (const file of ctx.files('js')) {
    const analysis = ctx.analyzeJs(file);
    const ordinal = createOrdinals();
    for (const node of analysis.nodes) {
      if (node.type !== 'CatchClause' || node.param?.type === 'Identifier') {
        continue;
      }
      const unit = analysis.unitOf(node);
      findings.push(
        makeFinding({
          rule: id,
          file,
          line: node.loc.start.line,
          col: node.loc.start.column + 1,
          symbol: unit.symbol,
          detail: ordinal(unit.symbol, 'catch'),
          message: node.param
            ? 'catch clause destructures the error; bind it to one identifier, e.g. `catch (err)`'
            : 'catch clause has no error binding; use `catch (err)` so the error can be logged or chained',
        }),
      );
    }
  }
  return findings;
}
