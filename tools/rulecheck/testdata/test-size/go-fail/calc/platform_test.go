//go:build linux && !medium

package calc

import (
	"os"
	"testing"
)

// A platform tag does not change the tier: this is still a small test, so it is checked.
func TestRemoveOnLinux(t *testing.T) {
	_ = os.Remove("x") // want: test-size
}
