#!/usr/bin/env bash
# Installs or upgrades the portable CI product into another repository.
#
# Usage: .github/ci/install.sh <target-repo> [--check-only]
#
#   Copies every file listed in .github/ci/manifest.txt into
#   <target-repo>/.github/, removes files that the target's previously
#   installed manifest listed but the new manifest no longer does, and then
#   verifies the target's Makefile against the interface contract.
#
#   Repository-owned files (CODEOWNERS, dependabot.yml, workflows/local-*.yml,
#   anything not in the manifest) are never written or removed. Symlinks under
#   the target's .github are never followed: a symlinked product file is
#   replaced, and a symlinked .github or parent directory is refused before
#   anything is written. A symlinked product file or directory in the source is
#   refused too. The <target-repo> argument itself is resolved like cd.
#
#   --check-only  report what would change and check the contract. The installer
#                 writes nothing, but the check runs the target's make (to read its
#                 rules and `make ci-config`), which the contract requires to write
#                 no files.
#
# Exit codes: 0 installed and contract satisfied, 1 contract not satisfied
# (files are still installed), 2 usage, environment or unsafe-target error.
set -euo pipefail

SRC_GITHUB="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST_REL="ci/manifest.txt"
RECOMMENDED_REPO_FILES=(CODEOWNERS dependabot.yml pull_request_template.md)

usage() {
  sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
  echo "install: $*" >&2
  exit 2
}

# Prints manifest entries (one per line), skipping comments and blanks.
read_manifest() {
  sed -e 's/#.*$//' -e 's/[[:space:]]*$//' -e '/^$/d' "$1"
}

# Paths that must never be managed by the product, even if a manifest lists them.
is_repo_owned() {
  case "$1" in
    workflows/local-*) return 0 ;;
    CODEOWNERS | dependabot.yml | pull_request_template.md | copilot-instructions.md) return 0 ;;
    CODE_OF_CONDUCT.md | ISSUE_TEMPLATE/*) return 0 ;;
  esac
  return 1
}

validate_entry() {
  case "$1" in
    /* | ../* | */../* | */.. | ..) die "unsafe manifest entry: $1" ;;
    # Ownership checks and the stale-entry pass compare entries as strings, so an alias such
    # as ./workflows/local-x.yml would bypass is_repo_owned. Only canonical paths are accepted.
    ./* | */./* | */. | . | *//* | */) die "manifest entry is not a canonical relative path: $1" ;;
  esac
  if is_repo_owned "$1"; then die "manifest lists a repository-owned path: $1"; fi
}

# Refuses entries whose parent directories under .github are symbolic links, so
# the installer never writes or deletes outside the target repository. A
# symlink at the entry itself is allowed; it is replaced, never followed.
check_parents() {
  local path="$dest" part parts
  IFS=/ read -ra parts <<<"$(dirname "$1")"
  for part in "${parts[@]}"; do
    [ "$part" = "." ] && continue
    path="$path/$part"
    [ ! -L "$path" ] || die "refusing to write through a symlink: .github/${path#"$dest"/}"
  done
  if [ -d "$dest/$1" ] && [ ! -L "$dest/$1" ]; then die "target path is a directory: .github/$1"; fi
}

# Refuses source entries that are, or sit under, a symbolic link inside the source .github, so
# only regular product files are ever copied.
check_source() {
  local path="$SRC_GITHUB" part parts
  IFS=/ read -ra parts <<<"$1"
  for part in "${parts[@]}"; do
    path="$path/$part"
    [ ! -L "$path" ] || die "refusing to copy a symlink from the source: .github/${path#"$SRC_GITHUB"/}"
  done
  [ -f "$path" ] || die "manifest entry missing from source: $1"
}

target=""
check_only=false
for arg in "$@"; do
  case "$arg" in
    --check-only) check_only=true ;;
    -h | --help)
      usage
      exit 0
      ;;
    -*) die "unknown option: $arg" ;;
    *)
      [ -z "$target" ] || die "only one target repository may be given"
      target="$arg"
      ;;
  esac
done
[ -n "$target" ] || {
  usage >&2
  exit 2
}
[ -d "$target" ] || die "target is not a directory: $target"
target="$(cd "$target" && pwd)"
dest="$target/.github"
[ "$dest" != "$SRC_GITHUB" ] || die "target is the source repository"
[ ! -L "$dest" ] || die "refusing to write through a symlink: .github"
# SRC_GITHUB is a logical path (pwd), so a symlinked source .github is still visible here.
[ ! -L "$SRC_GITHUB" ] || die "refusing to copy a symlink from the source: .github"
command -v node >/dev/null || die "node is required"

new_entries=()
while IFS= read -r entry; do
  validate_entry "$entry"
  check_source "$entry"
  new_entries+=("$entry")
done < <(read_manifest "$SRC_GITHUB/$MANIFEST_REL")

old_entries=()
check_parents "$MANIFEST_REL"
if [ -f "$dest/$MANIFEST_REL" ] && [ ! -L "$dest/$MANIFEST_REL" ]; then
  while IFS= read -r entry; do
    validate_entry "$entry"
    old_entries+=("$entry")
  done < <(read_manifest "$dest/$MANIFEST_REL")
fi

# Check every path before changing anything, so a refusal leaves the target as it was.
for entry in "${new_entries[@]}" "${old_entries[@]+"${old_entries[@]}"}"; do
  check_parents "$entry"
done

in_new() {
  local e
  for e in "${new_entries[@]}"; do [ "$e" = "$1" ] && return 0; done
  return 1
}

added=0 updated=0 unchanged=0 removed=0
verb() { if $check_only; then echo "would $1"; else echo "$2"; fi; }

for entry in "${old_entries[@]+"${old_entries[@]}"}"; do
  if ! in_new "$entry" && { [ -e "$dest/$entry" ] || [ -L "$dest/$entry" ]; }; then
    echo "$(verb remove removed) $entry"
    removed=$((removed + 1))
    if ! $check_only; then
      rm -f "$dest/$entry"
      # Drop parent directories emptied by the removal (never .github itself).
      dir="$(dirname "$dest/$entry")"
      while [ "$dir" != "$dest" ] && rmdir "$dir" 2>/dev/null; do dir="$(dirname "$dir")"; done
    fi
  fi
done

for entry in "${new_entries[@]}"; do
  src_file="$SRC_GITHUB/$entry"
  dest_file="$dest/$entry"
  if [ ! -e "$dest_file" ] && [ ! -L "$dest_file" ]; then
    echo "$(verb add added) $entry"
    added=$((added + 1))
  elif [ ! -L "$dest_file" ] && cmp -s "$src_file" "$dest_file"; then
    unchanged=$((unchanged + 1))
    continue
  else
    echo "$(verb update updated) $entry"
    updated=$((updated + 1))
  fi
  if ! $check_only; then
    mkdir -p "$(dirname "$dest_file")"
    # Unlink first so a symlinked or hardlinked destination is replaced, not written through.
    rm -f "$dest_file"
    cp -p "$src_file" "$dest_file"
  fi
done

echo "install: $added added, $updated updated, $removed removed, $unchanged unchanged$($check_only && echo ' (check only)')"

for f in "${RECOMMENDED_REPO_FILES[@]}"; do
  [ -e "$dest/$f" ] || echo "note: repository-owned file not found (recommended): .github/$f"
done

# Check the target's Makefile against the contract using the checker being installed.
status=0
node "$SRC_GITHUB/workflows/scripts/contract.mjs" check --dir "$target" || status=$?
if [ "$status" -ne 0 ]; then
  echo "install: target does not satisfy the interface contract; see .github/ci/CONTRACT.md" >&2
  [ "$status" -eq 1 ] && exit 1
  exit 2
fi
