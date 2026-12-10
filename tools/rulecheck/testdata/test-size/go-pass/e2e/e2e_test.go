//go:build large

package e2e

import (
	"net/http"
	"testing"
)

// Tests under a tiered root declare a tier; large tests may use the network.
func TestReachable(t *testing.T) {
	if http.StatusOK != 200 {
		t.Fatal("unexpected status constant")
	}
}
