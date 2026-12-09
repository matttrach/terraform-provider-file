#!/usr/bin/env node
// view_pr.js is find_pr.js under the name agents reach for when replacing `gh pr view`.
import { runCli } from './find_pr.js';
import { isMainModule } from './is-main-module.js';

export { runCli };

if (isMainModule(import.meta.url)) {
  runCli(process.argv.slice(2))
    .then(({ exitCode }) => {
      process.exitCode = exitCode;
    })
    .catch((err) => {
      console.error(`❌ ${err?.message || err}`);
      process.exitCode = 1;
    });
}
