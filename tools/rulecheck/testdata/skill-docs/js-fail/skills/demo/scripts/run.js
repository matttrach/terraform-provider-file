export function isMainModule(metaUrl) {
  return Boolean(metaUrl);
}

if (isMainModule(import.meta.url)) {
  console.log('run');
}
