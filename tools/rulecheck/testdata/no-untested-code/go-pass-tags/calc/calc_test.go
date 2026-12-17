//go:build medium

package calc

import "testing"

// Only compiled with -tags=medium: the fixture passes only if the rule forwards go.tags.
func TestAbs(t *testing.T) {
	if Abs(-2) != 2 || Abs(3) != 3 {
		t.Fatal("unexpected result")
	}
}
