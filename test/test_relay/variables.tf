variable "identifier" {
  type        = string
  description = "A unique identifier prefix for all AWS resources created."
}

variable "public_key" {
  type        = string
  description = "The public key content corresponding to the private key used for SSH access."
}

variable "private_key_path" {
  type        = string
  description = "The path to the local SSH private key file on your machine to authenticate with the EC2 instance."
}

variable "bundle_path" {
  type        = string
  description = "The path to a gzipped tarball of the provider source, test/ and examples/ to test on the server."
}

variable "terraform_version" {
  type        = string
  description = "The Terraform version to test with on the server. Defaults to the oldest supported version."
  default     = "1.5.7"
}

variable "go_version" {
  type        = string
  description = "The Go version to compile the provider and run the tests with on the server."
  default     = "1.26.0"
}
