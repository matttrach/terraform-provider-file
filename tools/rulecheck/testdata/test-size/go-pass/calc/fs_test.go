//go:build medium

package calc

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// A medium test may touch the filesystem and run subprocesses.
func TestHostFromFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "url.txt")
	if err := os.WriteFile(path, []byte("https://example.com"), 0600); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := Host(string(data)); got != "example.com" {
		t.Fatalf("Host() = %q", got)
	}
	_ = exec.Command("true")
}
