{
  # CI-only toolchain for the portable .github product. Not a developer shell.
  #
  # It holds exactly what the product's own workflows and scripts need. Tools for the
  # repository's make targets (compilers, terraform, linters, ...) belong to the
  # repository's own flake, which nix-run.sh layers on top of this shell.
  # See CONTRACT.md "Toolchain".
  description = "Portable CI product toolchain";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" "x86_64-darwin" ];

      # Only the Copilot CLI (used by pr-executor for merge summaries) is unfree.
      unfree = [ "github-copilot-cli" ];

      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f (import nixpkgs {
        inherit system;
        config.allowUnfreePredicate = pkg: builtins.elem (nixpkgs.lib.getName pkg) unfree;
      }));

      toolchain = pkgs: with pkgs; [
        # Shell basics (the CI container may be minimal)
        bashInteractive
        cacert
        coreutils
        diffutils
        findutils
        gawk
        gnugrep
        gnumake
        gnused
        gnutar
        gzip
        which

        # Product runtime
        curl
        gh
        git
        jq
        nodejs_24

        # Product lint and policy checks
        actionlint
        cspell
        eslint
        gitleaks
        shellcheck
        shfmt

        # Release and merge automation
        github-copilot-cli
        gnupg
        goreleaser
      ];
    in
    {
      packages = forAllSystems (pkgs: {
        default = pkgs.buildEnv {
          name = "ci-product-toolchain";
          paths = toolchain pkgs;
        };
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShellNoCC {
          packages = [ self.packages.${pkgs.stdenv.hostPlatform.system}.default ];
        };
      });
    };
}
