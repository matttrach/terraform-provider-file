// Files under scripts/lib/ are out of scope even with an entry point.
if (import.meta.main) {
  console.log('inner');
}
