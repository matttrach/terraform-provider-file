

provider "file" {}

locals {
  directory = (var.directory == "" ? "." : var.directory)
  name      = (var.name == "" ? "protected_example.txt" : var.name)
}

# This example sets the key with the hmac_secret_key argument instead of the TF_FILE_HMAC_SECRET_KEY environment variable.
# The key saved in state never authorizes a change, and Terraform sends no configuration when it destroys a resource,
# so destroying or replacing this file needs its key in the environment variable too.
# That is why this example uses the same key as the environment variable below.
resource "file_local" "protected" {
  protected       = true
  id              = "a57c553091a64b5beaee4589b2ae5475eaca4ad321e4468bce003323e55cc320"
  name            = join("_", ["a", local.name])
  directory       = local.directory
  contents        = "An example implementation of a protected file."
  hmac_secret_key = "thisisasupersecretkey"
}

# This example expects the `TF_FILE_HMAC_SECRET_KEY` environment variable to be set to "thisisasupersecretkey"
# If the environment variable isn't set, then the provider will error, asking for a secret key to be set.
resource "file_local" "protected_env" {
  protected = true
  id        = "a57c553091a64b5beaee4589b2ae5475eaca4ad321e4468bce003323e55cc320"
  name      = join("_", ["b", local.name])
  directory = local.directory
  contents  = "An example implementation of a protected file."
}

data "file_local" "protected" {
  name      = file_local.protected.name
  directory = file_local.protected.directory
}
