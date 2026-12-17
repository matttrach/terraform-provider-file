package calc

import (
	"net/http" // want: test-size
	goos "os"
	"os/exec" // want: test-size
	"path/filepath"
	"testing"

	"github.com/gruntwork-io/terratest/modules/terraform" // want: test-size
)

var setup = goos.MkdirAll("tmp", 0700) // want: test-size

// A small test (no tier tag) that touches the filesystem, network and subprocesses.
func TestLeaky(t *testing.T) {
	dir := t.TempDir() // want: test-size
	path := filepath.Join(dir, "a.txt")
	_ = goos.WriteFile(path, []byte("x"), 0600) // want: test-size
	_, _ = goos.ReadFile(path)                  // want: test-size
	_, _ = goos.ReadFile(path)                  // want: test-size
	_ = exec.Command("true")                    // want: test-size
	_ = http.StatusOK
	_ = terraform.Options{}
	_ = setup
}
