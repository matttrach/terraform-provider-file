import { isMainModule } from './helper.js';

function main() {
  console.log('run');
}

if (isMainModule(import.meta.url)) {
  main();
}
