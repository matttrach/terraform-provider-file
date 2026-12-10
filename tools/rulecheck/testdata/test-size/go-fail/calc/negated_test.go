//go:build !medium

package calc

import (
	"os"
	"testing"
)

// A constraint that holds without any tier tag still makes this a small test.
func TestNotMedium(t *testing.T) {
	_ = os.Remove("x") // want: test-size
	t.Chdir("..")      // want: test-size
}
