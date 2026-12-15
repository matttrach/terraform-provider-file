provider "aws" {
  default_tags {
    tags = {
      Owner = "terraform-ci@suse.com"
      Name  = var.identifier
      Id    = var.identifier
    }
  }
}

# rancher/access/aws needs a configured acme provider even though the domain is skipped.
provider "acme" {
  server_url = "https://acme-staging-v02.api.letsencrypt.org/directory"
}

locals {
  project_name = substr("tf-val-${substr(md5(var.identifier), 0, 5)}-${var.identifier}", 0, 20)
  username     = lower(local.project_name)
  image        = "sles-15"
  ip           = chomp(data.http.myip.response_body)

  home_remote_path   = "/home/${local.username}"
  bundle_remote_path = "${local.home_remote_path}/bundle.tar.gz"
}

data "http" "myip" {
  url = "https://ipinfo.io/ip"
  retry {
    attempts     = 2
    min_delay_ms = 1000
  }
}

module "access" {
  source                     = "rancher/access/aws"
  version                    = "v5.0.0"
  vpc_name                   = "${local.project_name}-vpc"
  vpc_type                   = "dualstack"
  vpc_public                 = true
  security_group_name        = "${local.project_name}-sg"
  security_group_type        = "egress"
  load_balancer_use_strategy = "skip"
  domain_use_strategy        = "skip"
}

resource "aws_key_pair" "temp_key" {
  key_name   = "${var.identifier}-temp-key"
  public_key = var.public_key
}

module "runner" {
  depends_on = [
    module.access,
    aws_key_pair.temp_key,
  ]
  source                     = "rancher/server/aws"
  version                    = "v2.0.4"
  image_type                 = local.image
  server_name                = local.project_name
  server_type                = "xl"
  subnet_name                = keys(module.access.subnets)[0]
  security_group_name        = module.access.security_group.tags_all.Name
  direct_access_use_strategy = "ssh"
  cloudinit_use_strategy     = "default"
  server_access_addresses = {
    "runnerSsh" = {
      port      = 22
      protocol  = "tcp"
      cidrs     = ["${local.ip}/32"]
      ip_family = "ipv4"
    }
  }
  server_user = {
    user                     = local.username
    aws_keypair_use_strategy = "select"
    ssh_key_name             = aws_key_pair.temp_key.key_name
    public_ssh_key           = var.public_key
    user_workfolder          = local.home_remote_path
    timeout                  = 5
  }
}

# The provider under test records how to reach the server it runs on. The large test compares this
# file with the outputs, which exercises file_local against values from real infrastructure.
resource "file_local" "server_info" {
  contents = jsonencode({
    ip   = module.runner.server.public_ip
    user = local.username
  })
  name      = "server_info.json"
  directory = path.root
}

resource "terraform_data" "provision_test" {
  depends_on = [
    module.access,
    module.runner,
    file_local.server_info,
  ]
  triggers_replace = {
    bundle = filesha256(var.bundle_path)
  }
  connection {
    type        = "ssh"
    user        = local.username
    private_key = file(var.private_key_path)
    agent       = false
    host        = module.runner.server.public_ip
  }

  # One archive of the provider source, test/ and examples/, built by the large test.
  provisioner "file" {
    source      = var.bundle_path
    destination = local.bundle_remote_path
  }

  # Install the toolchain, compile the provider natively and run the medium suite. A failing test
  # fails this provisioner, and so the apply and the large test.
  provisioner "remote-exec" {
    inline = [<<-EOT
      set -e

      if command -v apt-get >/dev/null 2>&1; then
        echo "==> Detected Ubuntu/Debian, installing packages..."
        sudo apt-get update -y > /dev/null
        sudo apt-get install -y git unzip curl tar gzip > /dev/null
      elif command -v zypper >/dev/null 2>&1; then
        echo "==> Detected SLES/SUSE, installing packages..."
        sudo zypper --non-interactive install unzip tar gzip > /dev/null
      else
        echo "Error: Unknown OS package manager"
        exit 1
      fi

      echo "==> Installing Terraform ${var.terraform_version}..."
      curl -fsSL -O https://releases.hashicorp.com/terraform/${var.terraform_version}/terraform_${var.terraform_version}_linux_amd64.zip
      unzip -o terraform_${var.terraform_version}_linux_amd64.zip > /dev/null
      sudo mv terraform /usr/local/bin/
      rm terraform_${var.terraform_version}_linux_amd64.zip

      echo "==> Installing Go ${var.go_version}..."
      curl -fsSL -O https://go.dev/dl/go${var.go_version}.linux-amd64.tar.gz
      sudo rm -rf /usr/local/go
      sudo tar -C /usr/local -xzf go${var.go_version}.linux-amd64.tar.gz
      rm go${var.go_version}.linux-amd64.tar.gz
      export PATH=/usr/local/go/bin:$PATH

      echo "==> Unpacking the source bundle..."
      cd ${local.home_remote_path}
      tar -xzf ${local.bundle_remote_path}
      rm ${local.bundle_remote_path}

      echo "==> Compiling the provider natively..."
      go build -o ${local.home_remote_path}/bin/terraform-provider-file .

      echo "==> Running the medium OS client tests..."
      go test -tags=medium -count=1 -timeout=600s ./internal/...

      echo "==> Running the medium terraform suite with Terraform ${var.terraform_version}..."
      cd ${local.home_remote_path}/test
      export REPO_ROOT="${local.home_remote_path}"
      go test -tags=medium -count=1 -p=1 -v -timeout=1500s ./...
    EOT
    ]
  }
}
