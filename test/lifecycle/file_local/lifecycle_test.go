//go:build medium

package file_local

import (
	"fmt"
	"strings"
	"testing"

	"github.com/rancher/terraform-provider-file/test/lifecycle"
)

// unprotectedKey is the fixed, public HMAC key the provider uses to derive
// the id of an unprotected file.
const unprotectedKey = "this-is-the-hmac-secret-key-that-will-be-used-to-calculate-the-hash-of-unprotected-files"

const importDefect = "file_local ImportState passes only the id through, so the import Read has no name or directory and drops the resource; import ID format pending maintainer decision"

const modeDefect = "file_local Update rewrites contents but never applies the configured mode to an existing file (OsFileClient.Update); fix pending maintainer decision"

// fileLocal renders a file_local resource block. dir is an HCL expression.
type fileLocal struct {
	label, dir, name, contents, permissions, extra string
}

func (f fileLocal) hcl() string {
	var b strings.Builder
	fmt.Fprintf(&b, "resource \"file_local\" %q {\n  directory = %s\n  name      = %q\n  contents  = %q\n", f.label, f.dir, f.name, f.contents)
	if f.permissions != "" {
		fmt.Fprintf(&b, "  permissions = %q\n", f.permissions)
	}
	b.WriteString(f.extra)
	b.WriteString("}\n\n")
	return b.String()
}

func protectedExtra(key, contents string) string {
	return fmt.Sprintf("  protected       = true\n  hmac_secret_key = %q\n  id              = %q\n", key, lifecycle.HMAC(contents, key))
}

// dataSource reads file_local.a back through the file_local data source.
const dataSource = `data "file_local" "a" {
  directory  = file_local.a.directory
  name       = file_local.a.name
  depends_on = [file_local.a]
}

output "a_contents" {
  value     = data.file_local.a.contents
  sensitive = true
}
`

func config(files ...fileLocal) string {
	var b strings.Builder
	for _, f := range files {
		b.WriteString(f.hcl())
	}
	b.WriteString(dataSource)
	return b.String()
}

// TestLifecycleFileLocal walks file_local through the user lifecycle:
// targeted and full apply, idempotence, forced replacement, in-place and
// replacing configuration changes, drift, targeted destroy, import and full
// destroy.
func TestLifecycleFileLocal(t *testing.T) {
	t.Parallel()
	ws := lifecycle.New(t)

	a := fileLocal{label: "a", dir: "local.dir", name: "a.txt", contents: "alpha"}
	b := fileLocal{label: "b", dir: "local.dir", name: "b.txt", contents: "bravo", permissions: "0640"}
	p := fileLocal{label: "protected", dir: "local.dir", name: "protected.txt", contents: "secret", extra: protectedExtra("key-one", "secret")}

	ws.Steps(
		// product-map: file_local targeted-apply
		lifecycle.Step{Name: "targeted apply creates only the target", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Config(config(a, b, p))
			w.Apply("-target=file_local.a")
			w.RequireState("file_local.a")
			w.RequireFile("a.txt", "alpha", 0o600)
			w.RequireAbsent("b.txt", "protected.txt")
		}},
		// product-map: file_local create
		// product-map: data.file_local read
		lifecycle.Step{Name: "full apply creates the rest", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Apply()
			w.RequireState("file_local.a", "file_local.b", "file_local.protected", "data.file_local.a")
			w.RequireFile("a.txt", "alpha", 0o600)
			w.RequireFile("b.txt", "bravo", 0o640)
			w.RequireFile("protected.txt", "secret", 0o600)
			if got := w.Output("a_contents"); got != "alpha" {
				t.Errorf("data source contents = %q, want %q", got, "alpha")
			}
		}},
		// product-map: file_local replan
		lifecycle.Step{Name: "re-plan is empty", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.RequireNoChanges()
		}},
		// product-map: file_local forced-replace
		lifecycle.Step{Name: "replace recreates the file", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RequireAction(t, w.Plan("-replace=file_local.b"), "file_local.b", lifecycle.ActionReplace)
			w.Apply("-replace=file_local.b")
			w.RequireFile("b.txt", "bravo", 0o640)
			w.RequireNoChanges()
		}},
		// product-map: file_local update:contents
		lifecycle.Step{Name: "contents change updates in place", Run: func(t *testing.T, w *lifecycle.Workspace) {
			a.contents = "alpha two"
			w.Config(config(a, b, p))
			lifecycle.RequireAction(t, w.Plan(), "file_local.a", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireFile("a.txt", "alpha two", 0o600)
			if got := w.Output("a_contents"); got != "alpha two" {
				t.Errorf("data source contents = %q, want %q", got, "alpha two")
			}
			w.RequireNoChanges()
		}},
		// product-map: file_local update:name
		lifecycle.Step{Name: "rename moves the file in place", Run: func(t *testing.T, w *lifecycle.Workspace) {
			a.name = "a-renamed.txt"
			w.Config(config(a, b, p))
			lifecycle.RequireAction(t, w.Plan(), "file_local.a", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireAbsent("a.txt")
			w.RequireFile("a-renamed.txt", "alpha two", 0o600)
			w.RequireNoChanges()
		}},
		// product-map: file_local update:directory
		lifecycle.Step{Name: "directory change moves the file in place", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Mkdir("sub", 0o755)
			b.dir = `"${local.dir}/sub"`
			w.Config(config(a, b, p))
			lifecycle.RequireAction(t, w.Plan(), "file_local.b", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireAbsent("b.txt")
			w.RequireFile("sub/b.txt", "bravo", 0o640)
			w.RequireNoChanges()
		}},
		// product-map: file_local update:permissions known-defect
		lifecycle.Step{Name: "permissions change updates in place", KnownDefect: modeDefect, Run: func(t *testing.T, w *lifecycle.Workspace) {
			// Work on a copy so a failure here does not leak into later steps.
			b := b
			b.permissions = "0600"
			w.Config(config(a, b, p))
			lifecycle.RequireAction(t, w.Plan(), "file_local.b", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireFile("sub/b.txt", "bravo", 0o600)
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "protected contents change without a new id is rejected", Run: func(t *testing.T, w *lifecycle.Workspace) {
			stale := p
			stale.contents = "secret two"
			w.Config(config(a, b, stale))
			if _, err := w.ApplyE(); err == nil {
				t.Fatal("apply succeeded with an id that does not match the new contents")
			}
			w.RequireFile("protected.txt", "secret", 0o600)
			w.Config(config(a, b, p))
		}},
		// product-map: file_local update:id
		lifecycle.Step{Name: "protected contents change with a matching id updates in place", Run: func(t *testing.T, w *lifecycle.Workspace) {
			p.contents = "secret two"
			p.extra = protectedExtra("key-one", "secret two")
			w.Config(config(a, b, p))
			lifecycle.RequireAction(t, w.Plan(), "file_local.protected", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireFile("protected.txt", "secret two", 0o600)
			w.RequireNoChanges()
		}},
		// product-map: file_local replace:hmac_secret_key
		lifecycle.Step{Name: "hmac key rotation replaces the file", Run: func(t *testing.T, w *lifecycle.Workspace) {
			p.extra = protectedExtra("key-two", p.contents)
			w.Config(config(a, b, p))
			lifecycle.RequireAction(t, w.Plan(), "file_local.protected", lifecycle.ActionReplace)
			w.Apply()
			w.RequireFile("protected.txt", "secret two", 0o600)
			w.RequireNoChanges()
		}},
		// product-map: file_local replace:protected
		lifecycle.Step{Name: "unprotecting a protected file replaces it", Run: func(t *testing.T, w *lifecycle.Workspace) {
			p.extra = ""
			w.Config(config(a, b, p))
			lifecycle.RequireAction(t, w.Plan(), "file_local.protected", lifecycle.ActionReplace)
			w.Apply()
			w.RequireFile("protected.txt", "secret two", 0o600)
			w.RequireNoChanges()
		}},
		// product-map: file_local drift
		lifecycle.Step{Name: "edited contents drift is restored", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.WriteFile("a-renamed.txt", "tampered", 0o600)
			lifecycle.RequireAction(t, w.Plan(), "file_local.a", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireFile("a-renamed.txt", "alpha two", 0o600)
			w.RequireNoChanges()
		}},
		// product-map: file_local drift
		lifecycle.Step{Name: "deleted file drift is recreated", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Remove("a-renamed.txt")
			lifecycle.RequireAction(t, w.Plan(), "file_local.a", lifecycle.ActionCreate)
			w.Apply()
			w.RequireFile("a-renamed.txt", "alpha two", 0o600)
			w.RequireNoChanges()
		}},
		// product-map: file_local drift known-defect
		lifecycle.Step{Name: "permissions drift is restored", KnownDefect: modeDefect, Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Chmod("a-renamed.txt", 0o600) })
			w.Chmod("a-renamed.txt", 0o644)
			lifecycle.RequireAction(t, w.Plan(), "file_local.a", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireFile("a-renamed.txt", "alpha two", 0o600)
			w.RequireNoChanges()
		}},
		// product-map: file_local targeted-destroy
		lifecycle.Step{Name: "targeted destroy removes only the target", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Destroy("-target=file_local.b")
			w.RequireState("file_local.a", "file_local.protected", "data.file_local.a")
			w.RequireAbsent("sub/b.txt")
			w.RequireFile("a-renamed.txt", "alpha two", 0o600)
		}},
		// product-map: file_local import known-defect
		lifecycle.Step{Name: "cli import adopts an existing file", KnownDefect: importDefect, Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Remove("sub/b.txt") })
			w.WriteFile("sub/b.txt", b.contents, 0o640)
			w.Import("file_local.b", lifecycle.HMAC(b.contents, unprotectedKey))
			w.RequireState("file_local.a", "file_local.b", "file_local.protected", "data.file_local.a")
			w.RequireNoChanges()
			w.Destroy("-target=file_local.b")
		}},
		// product-map: file_local import known-defect
		lifecycle.Step{Name: "import block adopts an existing file", KnownDefect: importDefect, Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Remove("sub/b.txt") })
			w.WriteFile("sub/b.txt", b.contents, 0o640)
			w.Config(config(a, b, p) + fmt.Sprintf("import {\n  to = file_local.b\n  id = %q\n}\n", lifecycle.HMAC(b.contents, unprotectedKey)))
			lifecycle.RequireAction(t, w.Plan(), "file_local.b", lifecycle.ActionNoOp)
			w.Apply()
			w.RequireState("file_local.a", "file_local.b", "file_local.protected", "data.file_local.a")
			w.RequireNoChanges()
		}},
		// product-map: file_local destroy
		lifecycle.Step{Name: "full destroy removes everything", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Config(config(a, b, p))
			w.Destroy()
			w.RequireState()
			w.RequireAbsent("a.txt", "a-renamed.txt", "b.txt", "sub/b.txt", "protected.txt")
		}},
	)
}
