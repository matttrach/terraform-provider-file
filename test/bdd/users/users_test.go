//go:build medium

// Package users runs the provider's user features (features/users), the
// product map's description of what users do with the provider.
package users

import (
	"testing"

	"github.com/rancher/terraform-provider-file/test/bdd/steps"
)

// product-map: feature.files-in-place
// product-map: feature.state-recovery
// product-map: feature.protected-files
// product-map: feature.directories
func TestUserFeatures(t *testing.T) {
	steps.Run(t, "features/users")
}
