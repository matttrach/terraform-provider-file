#!/usr/bin/env bash

# The import id is the path to the file to snapshot, "<directory>/<name>".
# The directory and name in the configuration should match the path,
# for example directory = "path/to/dir" and name = "file.txt".
terraform import file_local_snapshot.example "path/to/dir/file.txt"

# The import takes a new uncompressed snapshot of the file.
# The update_trigger argument can't be imported, so the next apply takes the snapshot again,
# or replaces it when the configuration sets compress = true.
