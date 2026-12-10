package e2e // want: test-size

import "testing"

// Everything under a tiered root must declare a tier build tag, even if it is pure.
func TestUntagged(t *testing.T) {
	t.Log("missing //go:build medium or large")
}
