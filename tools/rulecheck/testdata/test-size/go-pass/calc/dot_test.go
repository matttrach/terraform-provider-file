package calc

import (
	. "strings"
	"testing"
)

// A dot import of a package with no forbidden calls is fine.
func TestDotImport(t *testing.T) {
	if ToUpper("a") != "A" {
		t.Fatal("ToUpper")
	}
}
