//go:build medium

// Medium tests: these exercise the real filesystem (inside t.TempDir) so they are excluded from
// the small tier and run with `make testmedium`.
package file_client

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func writeFixture(t *testing.T, dir string, name string, data string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
		t.Fatalf("writing fixture: %v", err)
	}
}

func readFixture(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading %s: %v", path, err)
	}
	return data
}

func TestOsFileClientCreate(t *testing.T) {
	c := &OsFileClient{}
	t.Run("writes the contents with the requested permissions", func(t *testing.T) {
		dir := t.TempDir()
		if err := c.Create(dir, "a.txt", "hello", "0640"); err != nil {
			t.Fatalf("Create: %v", err)
		}
		path := filepath.Join(dir, "a.txt")
		if got := string(readFixture(t, path)); got != "hello" {
			t.Errorf("contents = %q, want %q", got, "hello")
		}
		info, err := os.Stat(path)
		if err != nil {
			t.Fatalf("stat: %v", err)
		}
		if info.Mode().Perm() != 0640 {
			t.Errorf("mode = %#o, want 0640", info.Mode().Perm())
		}
	})
	t.Run("truncates an existing file", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "a much longer original value")
		if err := c.Create(dir, "a.txt", "short", "0600"); err != nil {
			t.Fatalf("Create: %v", err)
		}
		if got := string(readFixture(t, filepath.Join(dir, "a.txt"))); got != "short" {
			t.Errorf("contents = %q, want %q", got, "short")
		}
	})
	t.Run("sets the permissions of an existing file", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "old")
		if err := c.Create(dir, "a.txt", "new", "0400"); err != nil {
			t.Fatalf("Create: %v", err)
		}
		mode, contents, err := c.Read(dir, "a.txt")
		if err != nil {
			t.Fatalf("Read: %v", err)
		}
		if mode != "0400" || contents != "new" {
			t.Errorf("Read = (%q, %q), want (%q, %q)", mode, contents, "0400", "new")
		}
	})
	t.Run("applies permissions the umask would filter", func(t *testing.T) {
		dir := t.TempDir()
		if err := c.Create(dir, "a.txt", "x", "0666"); err != nil {
			t.Fatalf("Create: %v", err)
		}
		mode, _, err := c.Read(dir, "a.txt")
		if err != nil {
			t.Fatalf("Read: %v", err)
		}
		if mode != "0666" {
			t.Errorf("mode = %q, want %q", mode, "0666")
		}
	})
	t.Run("rejects a non-octal permission string", func(t *testing.T) {
		dir := t.TempDir()
		if err := c.Create(dir, "a.txt", "x", "rwx"); err == nil {
			t.Fatal("expected an error for permissions \"rwx\"")
		}
		if _, err := os.Stat(filepath.Join(dir, "a.txt")); !os.IsNotExist(err) {
			t.Errorf("file should not exist after a failed create, stat err = %v", err)
		}
	})
	t.Run("fails when the directory does not exist", func(t *testing.T) {
		if err := c.Create(filepath.Join(t.TempDir(), "missing"), "a.txt", "x", "0600"); err == nil {
			t.Fatal("expected an error for a missing directory")
		}
	})
}

func TestOsFileClientRead(t *testing.T) {
	c := &OsFileClient{}
	t.Run("returns the mode and contents", func(t *testing.T) {
		dir := t.TempDir()
		if err := c.Create(dir, "a.txt", "hello\nworld", "0640"); err != nil {
			t.Fatalf("Create: %v", err)
		}
		mode, contents, err := c.Read(dir, "a.txt")
		if err != nil {
			t.Fatalf("Read: %v", err)
		}
		if mode != "0640" {
			t.Errorf("mode = %q, want %q", mode, "0640")
		}
		if contents != "hello\nworld" {
			t.Errorf("contents = %q, want %q", contents, "hello\nworld")
		}
	})
	t.Run("reports a missing file as file not found", func(t *testing.T) {
		_, _, err := c.Read(t.TempDir(), "missing.txt")
		if err == nil || err.Error() != "file not found" {
			t.Fatalf("err = %v, want \"file not found\"", err)
		}
	})
	t.Run("returns other stat errors as-is", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "plain", "x")
		// A regular file used as a directory gives ENOTDIR, which is not a not-exist error.
		_, _, err := c.Read(filepath.Join(dir, "plain"), "child")
		if err == nil || err.Error() == "file not found" {
			t.Fatalf("err = %v, want the raw stat error", err)
		}
	})
	t.Run("fails to read a directory", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.Mkdir(filepath.Join(dir, "sub"), 0700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if _, _, err := c.Read(dir, "sub"); err == nil {
			t.Fatal("expected an error reading a directory as a file")
		}
	})
}

func TestOsFileClientUpdate(t *testing.T) {
	c := &OsFileClient{}
	t.Run("rewrites the contents and permissions in place", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "old contents")
		if err := c.Update(dir, "a.txt", dir, "a.txt", "new", "0640"); err != nil {
			t.Fatalf("Update: %v", err)
		}
		mode, contents, err := c.Read(dir, "a.txt")
		if err != nil {
			t.Fatalf("Read: %v", err)
		}
		if contents != "new" {
			t.Errorf("contents = %q, want %q", contents, "new")
		}
		if mode != "0640" {
			t.Errorf("mode = %q, want %q", mode, "0640")
		}
	})
	t.Run("applies the permissions when moving the file", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "old")
		if err := c.Update(dir, "a.txt", dir, "b.txt", "new", "0644"); err != nil {
			t.Fatalf("Update: %v", err)
		}
		mode, _, err := c.Read(dir, "b.txt")
		if err != nil {
			t.Fatalf("Read: %v", err)
		}
		if mode != "0644" {
			t.Errorf("mode = %q, want %q", mode, "0644")
		}
	})
	t.Run("renames and moves the file", func(t *testing.T) {
		dir := t.TempDir()
		newDir := filepath.Join(dir, "moved")
		if err := os.Mkdir(newDir, 0700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		writeFixture(t, dir, "a.txt", "old")
		if err := c.Update(dir, "a.txt", newDir, "b.txt", "new", "0600"); err != nil {
			t.Fatalf("Update: %v", err)
		}
		if _, err := os.Stat(filepath.Join(dir, "a.txt")); !os.IsNotExist(err) {
			t.Errorf("old path should be gone, stat err = %v", err)
		}
		if got := string(readFixture(t, filepath.Join(newDir, "b.txt"))); got != "new" {
			t.Errorf("contents = %q, want %q", got, "new")
		}
	})
	t.Run("fails when the current file does not exist", func(t *testing.T) {
		dir := t.TempDir()
		if err := c.Update(dir, "missing.txt", dir, "b.txt", "new", "0600"); err == nil {
			t.Fatal("expected a rename error")
		}
	})
	t.Run("rejects a non-octal permission string", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "old")
		if err := c.Update(dir, "a.txt", dir, "a.txt", "new", "9"); err == nil {
			t.Fatal("expected an error for permissions \"9\"")
		}
		if got := string(readFixture(t, filepath.Join(dir, "a.txt"))); got != "old" {
			t.Errorf("contents changed to %q after a failed update", got)
		}
	})
	t.Run("does not move the file when the permission string is invalid", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "old")
		if err := c.Update(dir, "a.txt", dir, "b.txt", "new", "9"); err == nil {
			t.Fatal("expected an error for permissions \"9\"")
		}
		if got := string(readFixture(t, filepath.Join(dir, "a.txt"))); got != "old" {
			t.Errorf("contents changed to %q after a failed update", got)
		}
		if _, err := os.Stat(filepath.Join(dir, "b.txt")); !os.IsNotExist(err) {
			t.Errorf("new path should not exist after a failed update, stat err = %v", err)
		}
	})
	t.Run("fails when the directory does not exist", func(t *testing.T) {
		missing := filepath.Join(t.TempDir(), "missing")
		if err := c.Update(missing, "a.txt", missing, "a.txt", "new", "0600"); err == nil {
			t.Fatal("expected an open error")
		}
	})
	t.Run("recreates a file that was removed", func(t *testing.T) {
		dir := t.TempDir()
		if err := c.Update(dir, "a.txt", dir, "a.txt", "new", "0600"); err != nil {
			t.Fatalf("Update: %v", err)
		}
		if got := string(readFixture(t, filepath.Join(dir, "a.txt"))); got != "new" {
			t.Errorf("contents = %q, want %q", got, "new")
		}
	})
	t.Run("does not move the file when the rewrite fails", func(t *testing.T) {
		// A directory can't be opened for writing, so the rewrite fails: the source must stay put.
		dir := t.TempDir()
		if err := os.Mkdir(filepath.Join(dir, "a.txt"), 0700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := c.Update(dir, "a.txt", dir, "b.txt", "new", "0600"); err == nil {
			t.Fatal("expected an open error")
		}
		if _, err := os.Stat(filepath.Join(dir, "a.txt")); err != nil {
			t.Errorf("current path should still exist after a failed update, stat err = %v", err)
		}
		if _, err := os.Stat(filepath.Join(dir, "b.txt")); !os.IsNotExist(err) {
			t.Errorf("new path should not exist after a failed update, stat err = %v", err)
		}
	})
	t.Run("rewrites the file in place, keeping hard links", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "old")
		if err := os.Link(filepath.Join(dir, "a.txt"), filepath.Join(dir, "link.txt")); err != nil {
			t.Skipf("hard links aren't supported here: %v", err)
		}
		if err := c.Update(dir, "a.txt", dir, "a.txt", "new", "0600"); err != nil {
			t.Fatalf("Update: %v", err)
		}
		if got := string(readFixture(t, filepath.Join(dir, "link.txt"))); got != "new" {
			t.Errorf("hard link contents = %q, want %q", got, "new")
		}
	})
}

// TestOsFileClientUpdateDestination covers moves whose destination can't take the file.
func TestOsFileClientUpdateDestination(t *testing.T) {
	c := &OsFileClient{}
	for _, tc := range []struct {
		name  string
		setup func(t *testing.T, dir string) string
	}{
		{"leaves the file untouched when the new directory is missing", func(_ *testing.T, dir string) string {
			return filepath.Join(dir, "missing")
		}},
		{"leaves the file untouched when the new directory is a file", func(t *testing.T, dir string) string {
			writeFixture(t, dir, "plain", "")
			return filepath.Join(dir, "plain")
		}},
		{"leaves the file untouched when the new path is an existing directory", func(t *testing.T, dir string) string {
			if err := os.MkdirAll(filepath.Join(dir, "dest", "b.txt"), 0700); err != nil {
				t.Fatalf("mkdir: %v", err)
			}
			return filepath.Join(dir, "dest")
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			writeFixture(t, dir, "a.txt", "old")
			newDirectory := tc.setup(t, dir)
			err := c.Update(dir, "a.txt", newDirectory, "b.txt", "new", "0640")
			if err == nil || !strings.Contains(err.Error(), "checking the destination") {
				t.Fatalf("Update error = %v, want a destination error", err)
			}
			if got := string(readFixture(t, filepath.Join(dir, "a.txt"))); got != "old" {
				t.Errorf("contents = %q, want the file untouched (%q)", got, "old")
			}
			info, err := os.Stat(filepath.Join(dir, "a.txt"))
			if err != nil {
				t.Fatalf("stat: %v", err)
			}
			if info.Mode().Perm() != 0600 {
				t.Errorf("mode = %#o, want the file untouched (0600)", info.Mode().Perm())
			}
		})
	}
	t.Run("leaves the file untouched when the new directory can't be searched", func(t *testing.T) {
		if runtime.GOOS == "windows" || os.Geteuid() == 0 {
			t.Skip("needs directory permissions that apply to the test user")
		}
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "old")
		// Without search (x) permission the directory itself can be stat'ed, but nothing in it.
		hidden := filepath.Join(dir, "hidden")
		if err := os.Mkdir(hidden, 0600); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		t.Cleanup(func() { _ = os.Chmod(hidden, 0700) })
		err := c.Update(dir, "a.txt", hidden, "b.txt", "new", "0640")
		if err == nil || !strings.Contains(err.Error(), "checking the destination") || !errors.Is(err, os.ErrPermission) {
			t.Fatalf("Update error = %v, want a destination permission error", err)
		}
		if got := string(readFixture(t, filepath.Join(dir, "a.txt"))); got != "old" {
			t.Errorf("contents = %q, want the file untouched (%q)", got, "old")
		}
		info, err := os.Stat(filepath.Join(dir, "a.txt"))
		if err != nil {
			t.Fatalf("stat: %v", err)
		}
		if info.Mode().Perm() != 0600 {
			t.Errorf("mode = %#o, want the file untouched (0600)", info.Mode().Perm())
		}
	})
	t.Run("keeps the rewritten file at the current path when the rename fails", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root can write into a read-only directory")
		}
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "old")
		locked := filepath.Join(dir, "locked")
		if err := os.Mkdir(locked, 0500); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		t.Cleanup(func() { _ = os.Chmod(locked, 0700) })
		if err := c.Update(dir, "a.txt", locked, "b.txt", "new", "0600"); err == nil {
			t.Fatal("expected a rename error")
		}
		// The next refresh reads the new contents at the path in state, so the next apply only moves it.
		if got := string(readFixture(t, filepath.Join(dir, "a.txt"))); got != "new" {
			t.Errorf("contents at the current path = %q, want %q", got, "new")
		}
		if _, err := os.Stat(filepath.Join(locked, "b.txt")); !os.IsNotExist(err) {
			t.Errorf("new path should not exist after a failed rename, stat err = %v", err)
		}
	})
}

func TestOsFileClientWriteFile(t *testing.T) {
	t.Run("returns a refused chmod", func(t *testing.T) {
		// /dev/null is writable by everyone but owned by root, so chmod on it fails for other users.
		if runtime.GOOS == "windows" || os.Getuid() == 0 {
			t.Skip("needs a writable file the test user doesn't own")
		}
		info, err := os.Stat(os.DevNull)
		if err != nil {
			t.Skipf("can't stat %s: %v", os.DevNull, err)
		}
		if err := writeFile(os.DevNull, 0, "x", info.Mode().Perm()^0100); err == nil {
			t.Error("expected a chmod error")
		}
	})
	t.Run("writes a file that isn't regular without truncating it", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("needs /dev/null")
		}
		info, err := os.Stat(os.DevNull)
		if err != nil {
			t.Skipf("can't stat %s: %v", os.DevNull, err)
		}
		if err := writeFile(os.DevNull, 0, "x", info.Mode().Perm()); err != nil {
			t.Errorf("writeFile to %s: %v", os.DevNull, err)
		}
	})
}

func TestOsFileClientDelete(t *testing.T) {
	c := &OsFileClient{}
	t.Run("removes the file", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "x")
		if err := c.Delete(dir, "a.txt"); err != nil {
			t.Fatalf("Delete: %v", err)
		}
		if _, err := os.Stat(filepath.Join(dir, "a.txt")); !os.IsNotExist(err) {
			t.Errorf("file should be gone, stat err = %v", err)
		}
	})
	t.Run("is a no-op for a missing file", func(t *testing.T) {
		if err := c.Delete(t.TempDir(), "missing.txt"); err != nil {
			t.Fatalf("Delete: %v", err)
		}
	})
}

func TestOsFileClientCompress(t *testing.T) {
	c := &OsFileClient{}
	t.Run("gzips the file next to the original", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", strings.Repeat("compress me ", 100))
		if err := c.Compress(dir, "a.txt", "a.txt.gz"); err != nil {
			t.Fatalf("Compress: %v", err)
		}
		zr, err := gzip.NewReader(bytes.NewReader(readFixture(t, filepath.Join(dir, "a.txt.gz"))))
		if err != nil {
			t.Fatalf("gzip reader: %v", err)
		}
		got, err := io.ReadAll(zr)
		if err != nil {
			t.Fatalf("gunzip: %v", err)
		}
		if string(got) != strings.Repeat("compress me ", 100) {
			t.Errorf("round-trip mismatch: got %d bytes", len(got))
		}
	})
	t.Run("fails when the input does not exist", func(t *testing.T) {
		if err := c.Compress(t.TempDir(), "missing.txt", "out.gz"); err == nil {
			t.Fatal("expected an open error")
		}
	})
	t.Run("fails when the output cannot be created", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "x")
		if err := c.Compress(dir, "a.txt", filepath.Join("missing", "out.gz")); err == nil {
			t.Fatal("expected a create error")
		}
	})
	t.Run("fails when the input is a directory", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.Mkdir(filepath.Join(dir, "sub"), 0700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := c.Compress(dir, "sub", "out.gz"); err == nil {
			t.Fatal("expected a read error")
		}
	})
}

func TestOsFileClientEncode(t *testing.T) {
	c := &OsFileClient{}
	t.Run("base64 encodes the file next to the original", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "hello")
		if err := c.Encode(dir, "a.txt", "a.b64"); err != nil {
			t.Fatalf("Encode: %v", err)
		}
		if got, want := string(readFixture(t, filepath.Join(dir, "a.b64"))), base64.StdEncoding.EncodeToString([]byte("hello")); got != want {
			t.Errorf("encoded = %q, want %q", got, want)
		}
	})
	t.Run("fails when the input does not exist", func(t *testing.T) {
		if err := c.Encode(t.TempDir(), "missing.txt", "out.b64"); err == nil {
			t.Fatal("expected an open error")
		}
	})
	t.Run("fails when the output cannot be created", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "x")
		if err := c.Encode(dir, "a.txt", filepath.Join("missing", "out.b64")); err == nil {
			t.Fatal("expected a create error")
		}
	})
	t.Run("fails when the input is a directory", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.Mkdir(filepath.Join(dir, "sub"), 0700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := c.Encode(dir, "sub", "out.b64"); err == nil {
			t.Fatal("expected a read error")
		}
	})
}

func TestOsFileClientHash(t *testing.T) {
	c := &OsFileClient{}
	t.Run("returns the hex sha256 of the contents", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "hello")
		got, err := c.Hash(dir, "a.txt")
		if err != nil {
			t.Fatalf("Hash: %v", err)
		}
		if want := "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"; got != want {
			t.Errorf("hash = %q, want %q", got, want)
		}
	})
	t.Run("fails when the input does not exist", func(t *testing.T) {
		if _, err := c.Hash(t.TempDir(), "missing.txt"); err == nil {
			t.Fatal("expected an open error")
		}
	})
	t.Run("fails when the input is a directory", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.Mkdir(filepath.Join(dir, "sub"), 0700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if _, err := c.Hash(dir, "sub"); err == nil {
			t.Fatal("expected a read error")
		}
	})
}

func TestOsFileClientCopy(t *testing.T) {
	c := &OsFileClient{}
	t.Run("copies the contents", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "hello")
		if err := c.Copy(filepath.Join(dir, "a.txt"), filepath.Join(dir, "b.txt")); err != nil {
			t.Fatalf("Copy: %v", err)
		}
		if got := string(readFixture(t, filepath.Join(dir, "b.txt"))); got != "hello" {
			t.Errorf("contents = %q, want %q", got, "hello")
		}
	})
	t.Run("fails when the source does not exist", func(t *testing.T) {
		dir := t.TempDir()
		if err := c.Copy(filepath.Join(dir, "missing.txt"), filepath.Join(dir, "b.txt")); err == nil {
			t.Fatal("expected an open error")
		}
	})
	t.Run("fails when the destination cannot be created", func(t *testing.T) {
		dir := t.TempDir()
		writeFixture(t, dir, "a.txt", "x")
		if err := c.Copy(filepath.Join(dir, "a.txt"), filepath.Join(dir, "missing", "b.txt")); err == nil {
			t.Fatal("expected a create error")
		}
	})
	t.Run("fails when the source is a directory", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.Mkdir(filepath.Join(dir, "sub"), 0700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := c.Copy(filepath.Join(dir, "sub"), filepath.Join(dir, "b.txt")); err == nil {
			t.Fatal("expected a read error")
		}
	})
}

func TestOsFileClientApplyMode(t *testing.T) {
	t.Run("changes a mode that differs", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "a.txt")
		writeFixture(t, filepath.Dir(path), "a.txt", "x")
		f, err := os.OpenFile(path, os.O_WRONLY, 0)
		if err != nil {
			t.Fatalf("open: %v", err)
		}
		defer f.Close()
		if err := applyMode(f, 0640); err != nil {
			t.Fatalf("applyMode: %v", err)
		}
		info, err := os.Stat(path)
		if err != nil {
			t.Fatalf("stat: %v", err)
		}
		if info.Mode().Perm() != 0640 {
			t.Errorf("mode = %#o, want 0640", info.Mode().Perm())
		}
	})
	t.Run("skips chmod when the mode already matches", func(t *testing.T) {
		// /dev/null is writable by everyone but owned by root, so chmod on it fails for other
		// users: a nil error proves that a matching mode doesn't call chmod.
		if runtime.GOOS == "windows" || os.Getuid() == 0 {
			t.Skip("needs a writable file the test user doesn't own")
		}
		f, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
		if err != nil {
			t.Skipf("can't open %s: %v", os.DevNull, err)
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			t.Fatalf("stat: %v", err)
		}
		if err := applyMode(f, info.Mode().Perm()); err != nil {
			t.Errorf("applyMode with the current mode: %v", err)
		}
	})
	t.Run("fails when the file is closed", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "a.txt")
		writeFixture(t, filepath.Dir(path), "a.txt", "x")
		f, err := os.Open(path)
		if err != nil {
			t.Fatalf("open: %v", err)
		}
		f.Close()
		if err := applyMode(f, 0600); err == nil {
			t.Error("expected an error for a closed file")
		}
	})
}
