// Shared helper: its entry block only prints help, so it is not a CLI script and needs no docs.
export function isMainModule(metaUrl) {
  return Boolean(metaUrl) && process.argv.length > 1;
}

export function printHelp() {
  console.log('Usage: helper.js\n\nImported by the other scripts; performs no action itself.');
}

if (isMainModule(import.meta.url)) {
  printHelp();
}
