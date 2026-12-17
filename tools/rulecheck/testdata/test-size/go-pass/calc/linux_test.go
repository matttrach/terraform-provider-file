//go:build linux && !medium

package calc

import "testing"

// A platform tag does not change the tier: this is still a small test and it stays in-process.
func TestHostLinux(t *testing.T) {
	if got, _ := Host("http://a.b"); got != "a.b" {
		t.Fatalf("Host() = %q", got)
	}
}
