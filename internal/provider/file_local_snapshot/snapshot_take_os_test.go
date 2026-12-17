//go:build medium

// Medium tests: these take snapshots with the OS file client (inside t.TempDir) so they are
// excluded from the small tier and run with `make testmedium`.
package file_local_snapshot

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"

	c "github.com/rancher/terraform-provider-file/internal/provider/file_client"
)

// stagingClient is an OsFileClient that records the permissions of the directory the file is
// staged in. With lockStaging set, it makes the staging directory read-only after the last step,
// so the cleanup can't remove the staged files.
type stagingClient struct {
	c.OsFileClient
	stagingMode os.FileMode
	stagingDir  string
	lockStaging bool
}

func (s *stagingClient) Copy(currentPath string, newPath string) error {
	s.stagingDir = filepath.Dir(newPath)
	if info, err := os.Stat(s.stagingDir); err == nil {
		s.stagingMode = info.Mode().Perm()
	}
	return s.OsFileClient.Copy(currentPath, newPath)
}

func (s *stagingClient) Hash(directory string, name string) (string, error) {
	hash, err := s.OsFileClient.Hash(directory, name)
	if err == nil && s.lockStaging {
		err = os.Chmod(directory, 0500)
	}
	return hash, err
}

func TestLocalSnapshotResourceTakeSnapshotOs(t *testing.T) {
	t.Run("stages a relative name inside a private temporary directory and removes it", func(t *testing.T) {
		tempRoot := t.TempDir()
		t.Setenv("TMPDIR", tempRoot)
		source := t.TempDir()
		if err := os.Mkdir(filepath.Join(source, "sub"), 0700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := os.WriteFile(filepath.Join(source, "file.txt"), []byte("hello"), 0600); err != nil {
			t.Fatalf("writing the file: %v", err)
		}

		client := &stagingClient{}
		r := LocalSnapshotResource{client: client}
		// "../file.txt" resolves against the configured directory, but must not escape staging.
		encoded, id, err := r.takeSnapshot(filepath.Join(source, "sub"), "../file.txt", false)
		if err != nil {
			t.Fatalf("takeSnapshot: %v", err)
		}

		sum := sha256.Sum256([]byte("hello"))
		if want := base64.StdEncoding.EncodeToString([]byte("hello")); encoded != want {
			t.Errorf("encoded = %q, want %q", encoded, want)
		}
		if want := hex.EncodeToString(sum[:]); id != want {
			t.Errorf("id = %q, want %q (the SHA256 hash of the contents that were encoded)", id, want)
		}
		if client.stagingMode != 0700 {
			t.Errorf("staging directory mode = %#o, want 0700", client.stagingMode)
		}
		entries, err := os.ReadDir(tempRoot)
		if err != nil {
			t.Fatalf("reading the temporary directory: %v", err)
		}
		if len(entries) != 0 {
			t.Errorf("temporary directory has %d leftover entries, want none: %v", len(entries), entries)
		}
		if _, err := os.Stat(filepath.Join(filepath.Dir(tempRoot), "file.txt")); !os.IsNotExist(err) {
			t.Errorf("a staged file escaped the temporary directory, stat err = %v", err)
		}
	})
	t.Run("fails and returns no snapshot when the staged files can't be removed", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root can remove files from a read-only directory")
		}
		t.Setenv("TMPDIR", t.TempDir())
		source := t.TempDir()
		if err := os.WriteFile(filepath.Join(source, "file.txt"), []byte("hello"), 0600); err != nil {
			t.Fatalf("writing the file: %v", err)
		}

		client := &stagingClient{lockStaging: true}
		// Unlock the staging directory so that the test's own cleanup can remove it.
		t.Cleanup(func() {
			if client.stagingDir != "" {
				_ = os.Chmod(client.stagingDir, 0700)
			}
		})
		r := LocalSnapshotResource{client: client}
		encoded, id, err := r.takeSnapshot(source, "file.txt", false)
		if err == nil || !strings.Contains(err.Error(), "removing temporary directory") {
			t.Fatalf("takeSnapshot error = %v, want a removing temporary directory error", err)
		}
		if encoded != "" || id != "" {
			t.Errorf("takeSnapshot = (%q, %q), want no snapshot with the error", encoded, id)
		}
	})
}
