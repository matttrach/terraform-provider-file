//go:build large

// Package relay runs the large (release) tier: it deploys a fresh SLES 15 server in AWS with
// test/test_relay, and runs the whole medium suite on it natively, with the oldest supported
// terraform and a provider compiled on that server.
package relay

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gruntwork-io/terratest/modules/ssh"
	"github.com/gruntwork-io/terratest/modules/terraform"
	util "github.com/rancher/terraform-provider-file/test"
)

// bundleExcludes keeps local state, build output and the relay itself out of the source bundle.
var bundleExcludes = []string{
	"test/data",
	"test/test_relay",
	".terraform",
	".terraform.lock.hcl",
	"*.tfstate*",
	"*.test",
	"report.json",
}

// bundleSources are the paths, relative to the repository root, that the server needs to build
// the provider and run the medium suite.
var bundleSources = []string{"main.go", "go.mod", "go.sum", "internal", "test", "examples"}

// product-map: workflow.linux-release
// product-map: workflow.relay-server-info
func TestRelay(t *testing.T) {
	// Credentials alone are not consent: developers often have an AWS profile in their
	// environment, so deploying also needs the explicit opt-in that `make testlarge` sets.
	if os.Getenv("LARGE_TESTS") != "1" {
		t.Skip("SKIPPING the large tier: set LARGE_TESTS=1 (make testlarge does) to deploy real AWS infrastructure")
	}
	if os.Getenv("AWS_ACCESS_KEY_ID") == "" && os.Getenv("AWS_PROFILE") == "" {
		t.Skip("SKIPPING the large tier: TestRelay needs AWS credentials (AWS_ACCESS_KEY_ID or AWS_PROFILE)")
	}
	repoRoot, err := util.GetRepoRoot(t)
	if err != nil {
		t.Fatalf("getting repository root: %v", err)
	}

	// Everything the run writes, including the relay's terraform state, lives outside the
	// repository so that none of it is copied to the server or left behind in the checkout.
	work := t.TempDir()
	relayDir := filepath.Join(work, "relay")
	copyTerraformFiles(t, filepath.Join(repoRoot, "test", "test_relay"), relayDir)
	bundle := filepath.Join(work, "bundle.tar.gz")
	buildBundle(t, repoRoot, bundle)

	keyPair := ssh.GenerateRSAKeyPair(t, 2048)
	keyPath := filepath.Join(work, "id_rsa")
	if err := os.WriteFile(keyPath, []byte(keyPair.PrivateKey), 0o600); err != nil {
		t.Fatalf("writing the generated private key: %v", err)
	}
	// rancher/server/aws connects over SSH through an agent. This in-process agent holds only the
	// generated key, so the run never touches the developer's own agent and works in CI, which has
	// none. Registered before the destroy, so it outlives it (cleanups run last-in, first-out).
	agent := ssh.SshAgentWithKeyPair(t, keyPair)
	t.Cleanup(agent.Stop)
	cliConfig := filepath.Join(work, ".terraformrc")
	rc := fmt.Sprintf("provider_installation {\n  dev_overrides {\n    \"rancher/file\" = %q\n  }\n  direct {}\n}\n", filepath.Join(repoRoot, "bin"))
	if err := os.WriteFile(cliConfig, []byte(rc), 0o600); err != nil {
		t.Fatalf("writing CLI configuration: %v", err)
	}

	// Terraform and test/cleanup.sh must look in the same region, so pin it for both.
	region := os.Getenv("AWS_REGION")
	if region == "" {
		region = os.Getenv("AWS_DEFAULT_REGION")
	}
	if region == "" {
		region = "us-west-2"
	}

	id := util.GetID()
	options := terraform.WithDefaultRetryableErrors(t, &terraform.Options{
		TerraformDir: relayDir,
		Vars: map[string]interface{}{
			"identifier":       id,
			"public_key":       keyPair.PublicKey,
			"private_key_path": keyPath,
			"bundle_path":      bundle,
		},
		EnvVars: map[string]string{
			"TF_DATA_DIR":        filepath.Join(work, ".terraform"),
			"TF_CLI_CONFIG_FILE": cliConfig,
			"TF_IN_AUTOMATION":   "1",
			"AWS_REGION":         region,
			"SSH_AUTH_SOCK":      agent.SocketFile(),
		},
		RetryableTerraformErrors: util.GetRetryableTerraformErrors(),
		NoColor:                  true,
	})
	// Registered after t.TempDir, so it runs before the state is removed.
	t.Cleanup(func() {
		t.Log("Tearing down the AWS test relay...")
		if _, err := terraform.DestroyE(t, options); err != nil {
			t.Errorf("destroying the AWS test relay failed, running test/cleanup.sh %s in %s: %v", id, region, err)
			runCleanup(t, repoRoot, id, region)
		}
	})

	t.Logf("Deploying the AWS test relay (resources tagged Id=%s in %s) and running the medium suite on it...", id, region)
	t.Logf("If this run is interrupted, remove its resources with: AWS_REGION=%s ./test/cleanup.sh %s", region, id)
	if _, err := terraform.InitAndApplyE(t, options); err != nil {
		t.Fatalf("the relay deployment or the medium suite on the server failed (see the remote-exec output above): %v", err)
	}

	var info struct {
		IP   string `json:"ip"`
		User string `json:"user"`
	}
	contents, err := os.ReadFile(filepath.Join(relayDir, "server_info.json"))
	if err != nil {
		t.Fatalf("reading server_info.json written by file_local: %v", err)
	}
	if err := json.Unmarshal(contents, &info); err != nil {
		t.Fatalf("parsing server_info.json written by file_local: %v", err)
	}
	ip := terraform.Output(t, options, "server_ip")
	user := terraform.Output(t, options, "server_user")
	if info.IP != ip || info.User != user {
		t.Errorf("server_info.json records %s@%s, but the server is %s@%s", info.User, info.IP, user, ip)
	}
}

// runCleanup removes anything tagged with id that terraform destroy left behind.
func runCleanup(t *testing.T, repoRoot, id, region string) {
	t.Helper()
	// The script path is fixed and the id is passed as one argument, never through a shell.
	cmd := exec.Command("bash", filepath.Join(repoRoot, "test", "cleanup.sh"), id) //nolint:gosec // see above
	cmd.Env = append(os.Environ(), "AWS_REGION="+region)
	output, err := cmd.CombinedOutput()
	t.Logf("test/cleanup.sh output:\n%s", output)
	if err != nil {
		t.Errorf("test/cleanup.sh %s failed; remove resources tagged Id=%s in %s by hand: %v", id, id, region, err)
	}
}

// copyTerraformFiles copies the relay's top-level .tf files, and nothing else, into dst.
func copyTerraformFiles(t *testing.T, src, dst string) {
	t.Helper()
	if err := os.MkdirAll(dst, 0o755); err != nil {
		t.Fatalf("creating %s: %v", dst, err)
	}
	files, err := filepath.Glob(filepath.Join(src, "*.tf"))
	if err != nil || len(files) == 0 {
		t.Fatalf("listing the relay configuration in %s: %v (%d files)", src, err, len(files))
	}
	for _, file := range files {
		contents, err := os.ReadFile(file)
		if err != nil {
			t.Fatalf("reading %s: %v", file, err)
		}
		// filepath.Base keeps the copy inside dst.
		if err := os.WriteFile(filepath.Join(dst, filepath.Base(file)), contents, 0o600); err != nil { //nolint:gosec // see above
			t.Fatalf("copying %s: %v", file, err)
		}
	}
}

// buildBundle archives the source the server needs into one gzipped tarball, which is much
// faster to upload than a directory tree.
func buildBundle(t *testing.T, repoRoot, bundle string) {
	t.Helper()
	args := []string{"-czf", bundle}
	for _, pattern := range bundleExcludes {
		args = append(args, "--exclude="+pattern)
	}
	args = append(args, bundleSources...)
	cmd := exec.Command("tar", args...)
	cmd.Dir = repoRoot
	// Keeps macOS tar from adding AppleDouble (._*) entries.
	cmd.Env = append(os.Environ(), "COPYFILE_DISABLE=1")
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("building the source bundle (tar %s): %v\n%s", strings.Join(args, " "), err, output)
	}
}
