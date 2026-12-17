#!/usr/bin/env bash

# The import id is the path to the file, "<directory>/<name>".
# The directory and name in the configuration should match the path,
# for example directory = "path/to/dir" and name = "file.txt".
terraform import file_local.example "path/to/dir/file.txt"

# The file is imported as an unprotected file.
# If the configuration sets protected = true, then the next plan replaces the file,
# which needs the key that verifies its id (hmac_secret_key or TF_FILE_HMAC_SECRET_KEY).
