package calc

import (
	"os"
	"testing"
)

// A small test: in-process only. Reading environment variables and using non-forbidden os
// helpers is allowed.
func TestHost(t *testing.T) {
	got, err := Host("https://EXAMPLE.com/path")
	if err != nil || got != "example.com" {
		t.Fatalf("Host() = %q, %v", got, err)
	}
	_ = os.Getenv("HOME")
}
