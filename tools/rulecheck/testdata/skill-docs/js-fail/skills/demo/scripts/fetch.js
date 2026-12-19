import { isMainModule } from './run.js';

// The docs name prefetch.js and fetch.jsx, which are not this file.
if (isMainModule(import.meta.url)) {
  // want-above: skill-docs
  console.log('fetch');
}
