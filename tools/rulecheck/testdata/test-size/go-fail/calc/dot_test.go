package calc

import (
	. "os"
	"testing"
)

// A dot import hides the package name, so the call is unqualified.
func TestDotImport(t *testing.T) {
	_ = WriteFile("x", nil, 0600) // want: test-size
	_ = Getpid()
}
