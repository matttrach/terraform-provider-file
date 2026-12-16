//go:build medium || large

package relay

import (
	"os"
	"os/exec"
	"strings"
	"testing"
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
// the provider and run the medium suite. features holds the BDD feature files that test/bdd
// loads from the repository root.
var bundleSources = []string{"main.go", "go.mod", "go.sum", "internal", "test", "examples", "features"}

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
