//go:build medium

package directory

import (
	"fmt"
	"strings"
	"testing"

	"github.com/rancher/terraform-provider-file/test/lifecycle"
)

const importDefect = "file_local_directory ImportState passes only the id through, so the import Read finds no created attribute and fails with Bad State; import ID format pending maintainer decision"

// directory renders a file_local_directory resource block. path is relative to local.dir.
type directory struct {
	label, path, permissions string
}

func (d directory) hcl() string {
	var b strings.Builder
	fmt.Fprintf(&b, "resource \"file_local_directory\" %q {\n  path = \"${local.dir}/%s\"\n", d.label, d.path)
	if d.permissions != "" {
		fmt.Fprintf(&b, "  permissions = %q\n", d.permissions)
	}
	b.WriteString("}\n\n")
	return b.String()
}

// listing manages a file inside file_local_directory.listed and reads the
// directory back through the file_local_directory data source.
const listing = `resource "file_local" "inside" {
  directory = file_local_directory.listed.path
  name      = "inside.txt"
  contents  = "inside"
}

data "file_local_directory" "listed" {
  path       = file_local_directory.listed.path
  depends_on = [file_local.inside]
}

output "listed_files" {
  value = join(",", [for f in data.file_local_directory.listed.files : f.name])
}
`

func config(dirs ...directory) string {
	var b strings.Builder
	for _, d := range dirs {
		b.WriteString(d.hcl())
	}
	b.WriteString(listing)
	return b.String()
}

// TestLifecycleDirectory walks file_local_directory through the user
// lifecycle: targeted and full apply, idempotence, forced replacement,
// in-place and replacing configuration changes, drift, targeted destroy,
// import and full destroy.
func TestLifecycleDirectory(t *testing.T) {
	t.Parallel()
	ws := lifecycle.New(t)

	a := directory{label: "a", path: "a"}
	nested := directory{label: "nested", path: "x/y/z", permissions: "0750"}
	listed := directory{label: "listed", path: "listed", permissions: "0755"}
	all := []string{"file_local_directory.a", "file_local_directory.nested", "file_local_directory.listed", "file_local.inside", "data.file_local_directory.listed"}

	ws.Steps(
		// product-map: file_local_directory targeted-apply
		lifecycle.Step{Name: "targeted apply creates only the target", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Config(config(a, nested, listed))
			w.Apply("-target=file_local_directory.a")
			w.RequireState("file_local_directory.a")
			w.RequireDir("a", 0o700)
			w.RequireAbsent("x", "listed")
		}},
		// product-map: file_local_directory create
		// product-map: data.file_local_directory read
		lifecycle.Step{Name: "full apply creates the rest", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Apply()
			w.RequireState(all...)
			w.RequireDir("a", 0o700)
			w.RequireDir("x", 0o750)
			w.RequireDir("x/y/z", 0o750)
			w.RequireDir("listed", 0o755)
			w.RequireFile("listed/inside.txt", "inside", 0o600)
			if got := w.Output("listed_files"); got != "inside.txt" {
				t.Errorf("data source files = %q, want %q", got, "inside.txt")
			}
		}},
		// product-map: file_local_directory replan
		lifecycle.Step{Name: "re-plan is empty", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.RequireNoChanges()
		}},
		// product-map: file_local_directory forced-replace
		lifecycle.Step{Name: "replace recreates the directory", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RequireAction(t, w.Plan("-replace=file_local_directory.a"), "file_local_directory.a", lifecycle.ActionReplace)
			w.Apply("-replace=file_local_directory.a")
			w.RequireDir("a", 0o700)
			w.RequireNoChanges()
		}},
		// product-map: file_local_directory update:permissions
		lifecycle.Step{Name: "permissions change updates in place", Run: func(t *testing.T, w *lifecycle.Workspace) {
			a.permissions = "0755"
			w.Config(config(a, nested, listed))
			lifecycle.RequireAction(t, w.Plan(), "file_local_directory.a", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireDir("a", 0o755)
			w.RequireNoChanges()
		}},
		// product-map: file_local_directory replace:path
		lifecycle.Step{Name: "path change replaces the directory and removes what it created", Run: func(t *testing.T, w *lifecycle.Workspace) {
			nested.path = "q/r"
			w.Config(config(a, nested, listed))
			lifecycle.RequireAction(t, w.Plan(), "file_local_directory.nested", lifecycle.ActionReplace)
			w.Apply()
			w.RequireAbsent("x")
			w.RequireDir("q/r", 0o750)
			w.RequireNoChanges()
		}},
		// product-map: file_local_directory drift
		lifecycle.Step{Name: "permissions drift is restored", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Chmod("a", 0o700)
			lifecycle.RequireAction(t, w.Plan(), "file_local_directory.a", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireDir("a", 0o755)
			w.RequireNoChanges()
		}},
		// product-map: file_local_directory drift
		lifecycle.Step{Name: "deleted directory drift is recreated", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Remove("a")
			lifecycle.RequireAction(t, w.Plan(), "file_local_directory.a", lifecycle.ActionCreate)
			w.Apply()
			w.RequireDir("a", 0o755)
			w.RequireNoChanges()
		}},
		// product-map: file_local_directory targeted-destroy
		lifecycle.Step{Name: "targeted destroy removes only the target", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Destroy("-target=file_local_directory.nested")
			w.RequireState("file_local_directory.a", "file_local_directory.listed", "file_local.inside", "data.file_local_directory.listed")
			w.RequireAbsent("q")
			w.RequireDir("a", 0o755)
		}},
		// product-map: file_local_directory import known-defect
		lifecycle.Step{Name: "cli import adopts an existing directory", KnownDefect: importDefect, Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Remove("q") })
			w.Mkdir("q/r", 0o750)
			w.Import("file_local_directory.nested", lifecycle.SHA256(w.Path("q/r")))
			w.RequireState(all...)
			w.RequireNoChanges()
			w.Destroy("-target=file_local_directory.nested")
		}},
		// product-map: file_local_directory import known-defect
		lifecycle.Step{Name: "import block adopts an existing directory", KnownDefect: importDefect, Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Remove("q") })
			w.Mkdir("q/r", 0o750)
			w.Config(config(a, nested, listed) + fmt.Sprintf("import {\n  to = file_local_directory.nested\n  id = %q\n}\n", lifecycle.SHA256(w.Path("q/r"))))
			lifecycle.RequireAction(t, w.Plan(), "file_local_directory.nested", lifecycle.ActionNoOp)
			w.Apply()
			w.RequireState(all...)
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "a pre-existing directory is adopted and left in place on removal", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Remove("existing") })
			w.Mkdir("existing", 0o700)
			existing := directory{label: "existing", path: "existing"}
			w.Config(config(a, nested, listed, existing))
			w.Apply()
			w.RequireNoChanges()
			w.Config(config(a, nested, listed))
			w.Apply()
			// The resource did not create the directory, so destroying it leaves the directory behind.
			w.RequireDir("existing", 0o700)
			w.Remove("existing")
		}},
		// product-map: file_local_directory destroy
		lifecycle.Step{Name: "full destroy removes everything", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Config(config(a, nested, listed))
			w.Destroy()
			w.RequireState()
			w.RequireAbsent("a", "x", "q", "listed")
		}},
	)
}
