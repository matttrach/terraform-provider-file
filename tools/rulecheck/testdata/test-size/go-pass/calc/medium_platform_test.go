//go:build medium && !windows

package calc

import (
	"os"
	"testing"
)

// A tier tag with a platform tag is still a medium test, so it may touch the filesystem.
func TestRemoveMediumOffWindows(t *testing.T) {
	_ = os.Remove("x")
}
