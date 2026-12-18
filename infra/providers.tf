# Credentials come from GITHUB_TOKEN, or from `gh auth token` when GITHUB_TOKEN is unset or empty.
# The token needs admin access to the repository; see README.md.
#
# Retries use the provider defaults on purpose: the provider waits for the rate limit reset and
# for Retry-After, and does not retry other errors.
provider "github" {
  owner = "rancher"
}
