terraform {
  # Import blocks need Terraform 1.5 or later.
  required_version = ">= 1.5.0"

  required_providers {
    github = {
      source  = "integrations/github"
      version = "6.13.0"
    }
  }

  # State stays on the maintainer's machine. It is ignored by git (see the root .gitignore), so it
  # survives branch switches. Moving it to a shared backend such as S3 is a later change.
  backend "local" {}
}
