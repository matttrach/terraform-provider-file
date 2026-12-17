//go:build t1 && t2 && t3 && t4 && t5 && t6 && t7 && t8 && t9 && t10 && t11

package calc

import (
	"os"
	"testing"
)

// A constraint with more non-tier tags than isSmall tries is checked as a small test.
func TestRemoveWithManyTags(t *testing.T) {
	_ = os.Remove("x") // want: test-size
}
