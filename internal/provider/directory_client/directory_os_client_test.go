//go:build medium

// Medium tests: these exercise the real filesystem (inside t.TempDir) so they are excluded from
// the small tier and run with `make testmedium`.
package directory_client

import (
	"os"
	"path/filepath"
	"testing"
)

func assertDir(t *testing.T, path string) {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat %s: %v", path, err)
	}
	if !info.IsDir() {
		t.Fatalf("%s is not a directory", path)
	}
}

func assertMissing(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("%s should not exist, stat err = %v", path, err)
	}
}

func TestOsDirectoryClientCreate(t *testing.T) {
	c := &OsDirectoryClient{}
	t.Run("creates nested directories and returns the top-most new one", func(t *testing.T) {
		root := t.TempDir()
		created, err := c.Create(filepath.Join(root, "a", "b", "c"), "0700")
		if err != nil {
			t.Fatalf("Create: %v", err)
		}
		if want := filepath.Join(root, "a"); created != want {
			t.Errorf("created = %q, want %q", created, want)
		}
		assertDir(t, filepath.Join(root, "a", "b", "c"))
	})
	t.Run("returns nothing when the directory already exists", func(t *testing.T) {
		root := t.TempDir()
		created, err := c.Create(root, "0700")
		if err != nil {
			t.Fatalf("Create: %v", err)
		}
		if created != "" {
			t.Errorf("created = %q, want empty", created)
		}
	})
	t.Run("fails when the path is a file", func(t *testing.T) {
		root := t.TempDir()
		path := filepath.Join(root, "plain")
		if err := os.WriteFile(path, []byte("x"), 0600); err != nil {
			t.Fatalf("write: %v", err)
		}
		if _, err := c.Create(path, "0700"); err == nil {
			t.Fatal("expected an error for a path that is a file")
		}
	})
	t.Run("fails when a parent is a file", func(t *testing.T) {
		root := t.TempDir()
		if err := os.WriteFile(filepath.Join(root, "plain"), []byte("x"), 0600); err != nil {
			t.Fatalf("write: %v", err)
		}
		if _, err := c.Create(filepath.Join(root, "plain", "child"), "0700"); err == nil {
			t.Fatal("expected an error for a parent that is a file")
		}
	})
	t.Run("rejects a non-octal permission string without creating anything", func(t *testing.T) {
		root := t.TempDir()
		if _, err := c.Create(filepath.Join(root, "a", "b"), "rwx"); err == nil {
			t.Fatal("expected an error for permissions \"rwx\"")
		}
		assertMissing(t, filepath.Join(root, "a"))
	})
	t.Run("fails when a parent cannot be written", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root ignores directory permissions")
		}
		root := t.TempDir()
		locked := filepath.Join(root, "locked")
		if err := os.Mkdir(locked, 0500); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		t.Cleanup(func() { _ = os.Chmod(locked, 0700) })
		if _, err := c.Create(filepath.Join(locked, "child"), "0700"); err == nil {
			t.Fatal("expected a mkdir error")
		}
	})
}

func TestOsDirectoryClientRead(t *testing.T) {
	c := &OsDirectoryClient{}
	t.Run("returns the mode and a listing of files and subdirectories", func(t *testing.T) {
		root := t.TempDir()
		dir := filepath.Join(root, "d")
		if err := os.Mkdir(dir, 0750); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := os.Chmod(dir, 0750); err != nil { // independent of the umask
			t.Fatalf("chmod: %v", err)
		}
		if err := c.CreateFile(filepath.Join(dir, "f.txt"), "hello", "0600", ""); err != nil {
			t.Fatalf("CreateFile: %v", err)
		}
		if err := os.Mkdir(filepath.Join(dir, "sub"), 0700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		mode, files, err := c.Read(dir)
		if err != nil {
			t.Fatalf("Read: %v", err)
		}
		if mode != "0750" {
			t.Errorf("mode = %q, want %q", mode, "0750")
		}
		if len(files) != 2 {
			t.Fatalf("files = %v, want 2 entries", files)
		}
		if f := files["f.txt"]; f["IsDir"] != "false" || f["Size"] != "5" || f["Mode"] != "0600" || f["ModTime"] == "" {
			t.Errorf("f.txt = %v", f)
		}
		if s := files["sub"]; s["IsDir"] != "true" {
			t.Errorf("sub = %v", s)
		}
	})
	t.Run("fails when the directory does not exist", func(t *testing.T) {
		_, _, err := c.Read(filepath.Join(t.TempDir(), "missing"))
		if !os.IsNotExist(err) {
			t.Fatalf("err = %v, want a not-exist error", err)
		}
	})
	t.Run("fails on other stat errors", func(t *testing.T) {
		root := t.TempDir()
		if err := os.WriteFile(filepath.Join(root, "plain"), []byte("x"), 0600); err != nil {
			t.Fatalf("write: %v", err)
		}
		_, _, err := c.Read(filepath.Join(root, "plain", "child"))
		if err == nil || os.IsNotExist(err) {
			t.Fatalf("err = %v, want a non-not-exist stat error", err)
		}
	})
	t.Run("fails when the path is a file", func(t *testing.T) {
		root := t.TempDir()
		path := filepath.Join(root, "plain")
		if err := os.WriteFile(path, []byte("x"), 0600); err != nil {
			t.Fatalf("write: %v", err)
		}
		if _, _, err := c.Read(path); err == nil {
			t.Fatal("expected a read-dir error")
		}
	})
}

func TestOsDirectoryClientUpdate(t *testing.T) {
	c := &OsDirectoryClient{}
	t.Run("changes the permissions", func(t *testing.T) {
		root := t.TempDir()
		if err := c.Update(root, "0750"); err != nil {
			t.Fatalf("Update: %v", err)
		}
		mode, _, err := c.Read(root)
		if err != nil {
			t.Fatalf("Read: %v", err)
		}
		if mode != "0750" {
			t.Errorf("mode = %q, want %q", mode, "0750")
		}
	})
	t.Run("rejects a non-octal permission string", func(t *testing.T) {
		if err := c.Update(t.TempDir(), "rwx"); err == nil {
			t.Fatal("expected an error for permissions \"rwx\"")
		}
	})
	t.Run("fails when the directory does not exist", func(t *testing.T) {
		if err := c.Update(filepath.Join(t.TempDir(), "missing"), "0700"); err == nil {
			t.Fatal("expected a chmod error")
		}
	})
}

func TestOsDirectoryClientDelete(t *testing.T) {
	c := &OsDirectoryClient{}
	t.Run("ignores an empty path", func(t *testing.T) {
		if err := c.Delete(""); err != nil {
			t.Fatalf("Delete: %v", err)
		}
	})
	t.Run("removes the directory recursively", func(t *testing.T) {
		root := t.TempDir()
		top := filepath.Join(root, "a")
		if _, err := c.Create(filepath.Join(top, "b"), "0700"); err != nil {
			t.Fatalf("Create: %v", err)
		}
		if err := c.CreateFile(filepath.Join(top, "b", "f.txt"), "x", "0600", ""); err != nil {
			t.Fatalf("CreateFile: %v", err)
		}
		if err := c.Delete(top); err != nil {
			t.Fatalf("Delete: %v", err)
		}
		assertMissing(t, top)
	})
}

func TestOsDirectoryClientCreateFile(t *testing.T) {
	c := &OsDirectoryClient{}
	t.Run("writes the file", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "f.txt")
		if err := c.CreateFile(path, "hello", "0600", ""); err != nil {
			t.Fatalf("CreateFile: %v", err)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		if string(data) != "hello" {
			t.Errorf("contents = %q, want %q", data, "hello")
		}
	})
	t.Run("rejects a non-octal permission string", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "f.txt")
		if err := c.CreateFile(path, "hello", "rwx", ""); err == nil {
			t.Fatal("expected an error for permissions \"rwx\"")
		}
		assertMissing(t, path)
	})
}
