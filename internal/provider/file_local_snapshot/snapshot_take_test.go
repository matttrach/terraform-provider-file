package file_local_snapshot

import (
	"errors"
	"strings"
	"testing"

	c "github.com/rancher/terraform-provider-file/internal/provider/file_client"
)

var errInjected = errors.New("injected failure")

// failingClient is a MemoryFileClient whose method named in fail returns errInjected.
type failingClient struct {
	*c.MemoryFileClient
	fail string
}

func (f *failingClient) Copy(currentPath string, newPath string) error {
	if f.fail == "Copy" {
		return errInjected
	}
	return f.MemoryFileClient.Copy(currentPath, newPath)
}

func (f *failingClient) Compress(directory string, name string, compressedName string) error {
	if f.fail == "Compress" {
		return errInjected
	}
	return f.MemoryFileClient.Compress(directory, name, compressedName)
}

func (f *failingClient) Encode(directory string, name string, encodedName string) error {
	if f.fail == "Encode" {
		return errInjected
	}
	return f.MemoryFileClient.Encode(directory, name, encodedName)
}

func (f *failingClient) Read(directory string, name string) (string, string, error) {
	if f.fail == "Read" {
		return "", "", errInjected
	}
	return f.MemoryFileClient.Read(directory, name)
}

func (f *failingClient) Hash(directory string, name string) (string, error) {
	if f.fail == "Hash" {
		return "", errInjected
	}
	return f.MemoryFileClient.Hash(directory, name)
}

func newSnapshotClient(t *testing.T, fail string) *failingClient {
	t.Helper()
	client := &failingClient{MemoryFileClient: &c.MemoryFileClient{}, fail: fail}
	if err := client.Create(defaultDirectory, testName, testContents, defaultPermissions); err != nil {
		t.Fatalf("setting up the file: %v", err)
	}
	return client
}

func TestLocalSnapshotResourceTakeSnapshot(t *testing.T) {
	t.Run("compressed snapshot", func(t *testing.T) {
		r := LocalSnapshotResource{client: newSnapshotClient(t, "")}
		encoded, id, err := r.takeSnapshot(defaultDirectory, testName, true)
		if err != nil {
			t.Fatalf("takeSnapshot: %v", err)
		}
		if encoded != testEncoded || id != testID {
			t.Errorf("takeSnapshot = (%q, %q), want (%q, %q)", encoded, id, testEncoded, testID)
		}
	})

	failures := []struct {
		fail string
		want string
	}{
		{"Copy", "copying file to temporary directory"},
		{"Compress", "compressing file"},
		{"Encode", "encoding file"},
		{"Read", "reading encoded file"},
		{"Hash", "hashing file"},
	}
	for _, tc := range failures {
		t.Run(tc.fail+" failure", func(t *testing.T) {
			r := LocalSnapshotResource{client: newSnapshotClient(t, tc.fail)}
			_, _, err := r.takeSnapshot(defaultDirectory, testName, true)
			if !errors.Is(err, errInjected) || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("takeSnapshot error = %v, want %q wrapping the injected failure", err, tc.want)
			}
		})
	}

	t.Run("temporary directory failure", func(t *testing.T) {
		// A path below a device file can't be created, so MkdirAll fails without touching the disk.
		t.Setenv("TMPDIR", "/dev/null")
		r := LocalSnapshotResource{client: newSnapshotClient(t, "")}
		_, _, err := r.takeSnapshot(defaultDirectory, testName, false)
		if err == nil || !strings.Contains(err.Error(), "creating temporary directory") {
			t.Errorf("takeSnapshot error = %v, want a temporary directory error", err)
		}
	})
}
