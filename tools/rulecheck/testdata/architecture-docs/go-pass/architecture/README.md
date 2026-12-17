# Architecture

- `internal/store/` holds the storage client and depends on `example.com/direct`.
- `internal/store/disk` writes files; command-line parsing uses example.com/single.
