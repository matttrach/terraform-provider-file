package lifecycle

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"testing"
)

// KnownDefectsEnv opts into running steps that exercise a known product
// defect. Those steps are skipped, loudly, unless it is set to "1".
const KnownDefectsEnv = "LIFECYCLE_KNOWN_DEFECTS"

// skipKnownDefect skips the step unless KnownDefectsEnv is "1", putting the
// defect description in the test report rather than hiding it.
func skipKnownDefect(t *testing.T, description string) {
	t.Helper()
	if os.Getenv(KnownDefectsEnv) != "1" {
		t.Skipf("KNOWN DEFECT: %s (set %s=1 to run this step)", description, KnownDefectsEnv)
	}
}

// RestoreOnFailure registers fn to run after the step if it failed. Steps
// that document a known defect use it to undo out-of-band changes, such as
// files written for an import, so the remaining steps start from a clean state.
func RestoreOnFailure(t *testing.T, fn func()) {
	t.Helper()
	t.Cleanup(func() {
		if t.Failed() {
			fn()
		}
	})
}

// HMAC returns the hex HMAC-SHA256 of contents under key, which is how the
// provider derives a file_local id.
func HMAC(contents, key string) string {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(contents))
	return hex.EncodeToString(mac.Sum(nil))
}

// SHA256 returns the hex SHA-256 of s, which is how the provider derives a
// file_local_directory id from its path.
func SHA256(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}
