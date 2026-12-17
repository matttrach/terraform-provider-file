#!/usr/bin/env bash

# The import id is the path to the directory, it should match the path in the configuration exactly.
terraform import file_local_directory.example "path/to/dir"

# The imported directory becomes the 'created' directory,
# so destroying the resource removes the directory and everything in it, but not its parents.
