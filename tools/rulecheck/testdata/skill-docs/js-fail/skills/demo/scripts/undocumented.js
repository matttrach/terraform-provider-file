import { pathToFileURL } from 'node:url';

if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log('undocumented'); // want: skill-docs
