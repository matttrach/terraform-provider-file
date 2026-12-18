resource "github_actions_repository_permissions" "this" {
  repository           = github_repository.this.name
  enabled              = true
  allowed_actions      = "selected"
  sha_pinning_required = true

  allowed_actions_config {
    github_owned_allowed = true
    verified_allowed     = false
    patterns_allowed = [
      "anchore/sbom-action/download-syft@*",
      "aquasecurity/*",
      "aws-actions/*",
      "azure/*",
      "changesets/action@*",
      "changesets/bot@*",
      "codecov/codecov-action@*",
      "crate-ci/typos@*",
      "docker/*",
      "docker://gcr.io/kaniko-project/executor:*",
      "fossas/fossa-action@*",
      "github-community-projects/issue-metrics@*",
      "golang/*",
      "golangci/*",
      "google-github-actions/*",
      "google/*",
      "googleapis/release-please-action@*",
      "goreleaser/*",
      "hashicorp/setup-packer@*",
      "hashicorp/setup-terraform@*",
      "hashicorp/vault-action@*",
      "helm/*",
      "kubernetes-sigs/*",
      "kubernetes/*",
      "kubewarden/*",
      "neuvector/*",
      "openvex/setup-vexctl@*",
      "oras-project/setup-oras@*",
      "ossf/scorecard-action@*",
      "rancher-eio/*",
      "rancher-sandbox/azure-janitor@*",
      "rancher-sandbox/highlander-reusable-workflows/*",
      "rancher/*",
      "rancherlabs/*",
      "renovatebot/*",
      "ruby/*",
      "runs-on/cache@*",
      "rustsec/audit-check@*",
      "sigstore/cosign-installer@*",
      "slackapi/slack-github-action@*",
      "slsa-framework/*",
      "updatecli/*",
      "zizmorcore/zizmor-action@*",
    ]
  }
}

# Known exception, imported unchanged: workflows that don't declare permissions get a write token
# that can also approve pull requests. Every workflow in .github/workflows declares its own
# permissions and none approves pull requests, so a follow-up change will set these to "read"
# and false.
resource "github_workflow_repository_permissions" "this" {
  repository                       = github_repository.this.name
  default_workflow_permissions     = "write"
  can_approve_pull_request_reviews = true
}
