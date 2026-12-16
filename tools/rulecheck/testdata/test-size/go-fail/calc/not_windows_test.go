//go:build !windows

package calc

import (
	"os"
	"testing"
)

// A negated platform tag does not change the tier either: this small test builds on every other
// platform, so it is checked.
func TestRemoveOffWindows(t *testing.T) {
	_ = os.Remove("x") // want: test-size
}
