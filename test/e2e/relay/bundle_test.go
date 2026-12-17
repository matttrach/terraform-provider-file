//go:build medium

package relay

import (
	"archive/tar"
	"compress/gzip"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	util "github.com/rancher/terraform-provider-file/test"
)

// TestBundleHasWhatTheRelayRuns builds the relay's source bundle from this checkout and checks
// that it holds everything the server needs to build the provider and run the medium suite from
// the repository root, and none of the relay itself.
//
// product-map: workflow.linux-release
func TestBundleHasWhatTheRelayRuns(t *testing.T) {
	repoRoot, err := util.GetRepoRoot(t)
	if err != nil {
		t.Fatalf("getting repository root: %v", err)
	}
	bundle := filepath.Join(t.TempDir(), "bundle.tar.gz")
	buildBundle(t, repoRoot, bundle)
	entries := bundleEntries(t, bundle)

	required := []string{
		"main.go",
		"go.mod",
		"go.sum",
		// test/bdd loads its feature files from <repo root>/features.
		"features/users/",
		// The CLI configuration every terraform test points TF_CLI_CONFIG_FILE at.
		"test/.terraformrc",
	}
	for _, path := range required {
		if !hasEntry(entries, path) {
			t.Errorf("the relay bundle is missing %s", path)
		}
	}
	for _, prefix := range []string{"internal/", "examples/"} {
		if !hasPrefix(entries, prefix) {
			t.Errorf("the relay bundle has nothing under %s", prefix)
		}
	}
	if !hasSuffixUnder(entries, "features/users/", ".feature") {
		t.Errorf("the relay bundle has no .feature files under features/users/")
	}
	if hasPrefix(entries, "test/test_relay/") || hasEntry(entries, "test/test_relay") {
		t.Errorf("the relay bundle includes the relay configuration test/test_relay")
	}
}

// bundleEntries lists the names in a gzipped tarball, without any leading "./".
func bundleEntries(t *testing.T, bundle string) []string {
	t.Helper()
	file, err := os.Open(bundle) //nolint:gosec // the path is built under t.TempDir
	if err != nil {
		t.Fatalf("opening the bundle: %v", err)
	}
	defer func() { _ = file.Close() }()
	gz, err := gzip.NewReader(file)
	if err != nil {
		t.Fatalf("reading the bundle as gzip: %v", err)
	}
	defer func() { _ = gz.Close() }()
	reader := tar.NewReader(gz)
	var entries []string
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			return entries
		}
		if err != nil {
			t.Fatalf("listing the bundle: %v", err)
		}
		entries = append(entries, strings.TrimPrefix(header.Name, "./"))
	}
}

func hasEntry(entries []string, name string) bool {
	for _, entry := range entries {
		if entry == name || entry == strings.TrimSuffix(name, "/") {
			return true
		}
	}
	return false
}

func hasPrefix(entries []string, prefix string) bool {
	for _, entry := range entries {
		if strings.HasPrefix(entry, prefix) {
			return true
		}
	}
	return false
}

func hasSuffixUnder(entries []string, prefix, suffix string) bool {
	for _, entry := range entries {
		if strings.HasPrefix(entry, prefix) && strings.HasSuffix(entry, suffix) {
			return true
		}
	}
	return false
}
