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
		lifecycle.Step{Name: "targeted apply creates only the target", Run: func(_ *testing.T, w *lifecycle.Workspace) {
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
		lifecycle.Step{Name: "re-plan is empty", Run: func(_ *testing.T, w *lifecycle.Workspace) {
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
		// product-map: file_local update:permissions
		lifecycle.Step{Name: "permissions change updates in place", Run: func(t *testing.T, w *lifecycle.Workspace) {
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
			// the old key verifies the existing file from the environment, the new key comes from the configuration
			lifecycle.RestoreOnFailure(t, func() { w.Setenv(hmacKeyEnv, "") })
			w.Setenv(hmacKeyEnv, "key-one")
			p.extra = protectedExtra("key-two", p.contents)
			w.Config(config(a, b, p))
			lifecycle.RequireAction(t, w.Plan(), "file_local.protected", lifecycle.ActionReplace)
			w.Apply()
			w.RequireFile("protected.txt", "secret two", 0o600)
			w.RequireNoChanges()
			w.Setenv(hmacKeyEnv, "")
		}},
		// product-map: file_local replace:protected
		lifecycle.Step{Name: "unprotecting a protected file replaces it", Run: func(t *testing.T, w *lifecycle.Workspace) {
			// destroying the protected file needs its key in the environment
			lifecycle.RestoreOnFailure(t, func() { w.Setenv(hmacKeyEnv, "") })
			w.Setenv(hmacKeyEnv, "key-two")
			p.extra = ""
			w.Config(config(a, b, p))
			lifecycle.RequireAction(t, w.Plan(), "file_local.protected", lifecycle.ActionReplace)
			w.Apply()
			w.RequireFile("protected.txt", "secret two", 0o600)
			w.RequireNoChanges()
			w.Setenv(hmacKeyEnv, "")
		}},
		lifecycle.Step{Name: "a key on an unprotected file fails plan", Run: func(t *testing.T, w *lifecycle.Workspace) {
			// create would save an empty key, so the configured key would replace the file on every plan
			keyed := p
			keyed.extra = "  hmac_secret_key = \"key-two\"\n"
			w.Config(config(a, b, keyed))
			requirePlanRejected(t, w, "Key set on an unprotected file")
			w.Config(config(a, b, p))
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
		// product-map: file_local drift
		lifecycle.Step{Name: "permissions drift is restored", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Chmod("a-renamed.txt", 0o644)
			lifecycle.RequireAction(t, w.Plan(), "file_local.a", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireFile("a-renamed.txt", "alpha two", 0o600)
			w.RequireNoChanges()
		}},
		// product-map: file_local targeted-destroy
		lifecycle.Step{Name: "targeted destroy removes only the target", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Destroy("-target=file_local.b")
			w.RequireState("file_local.a", "file_local.protected", "data.file_local.a")
			w.RequireAbsent("sub/b.txt")
			w.RequireFile("a-renamed.txt", "alpha two", 0o600)
		}},
		// product-map: file_local import
		lifecycle.Step{Name: "cli import adopts an existing file", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Remove("sub/b.txt") })
			w.WriteFile("sub/b.txt", b.contents, 0o600)
			w.Import("file_local.b", w.Path("sub/b.txt"))
			w.RequireState("file_local.a", "file_local.b", "file_local.protected", "data.file_local.a")
			w.RequireNoChanges()
			w.Destroy("-target=file_local.b")
			w.RequireAbsent("sub/b.txt")
		}},
		// product-map: file_local import
		lifecycle.Step{Name: "import block adopts an existing file", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Remove("sub/b.txt") })
			w.WriteFile("sub/b.txt", b.contents, 0o600)
			w.Config(config(a, b, p) + fmt.Sprintf("import {\n  to = file_local.b\n  id = %q\n}\n\noutput \"b_id\" {\n  value = file_local.b.id\n}\n", w.Path("sub/b.txt")))
			lifecycle.RequireAction(t, w.Plan(), "file_local.b", lifecycle.ActionNoOp)
			w.Apply()
			w.RequireState("file_local.a", "file_local.b", "file_local.protected", "data.file_local.a")
			// the imported file is unprotected, so its id is derived with the public key
			if got, want := w.Output("b_id"), lifecycle.HMAC(b.contents, unprotectedKey); got != want {
				t.Errorf("imported id = %q, want %q", got, want)
			}
			w.RequireNoChanges()
		}},
		// product-map: file_local destroy
		lifecycle.Step{Name: "full destroy removes everything", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Config(config(a, b, p))
			w.Destroy()
			w.RequireState()
			w.RequireAbsent("a.txt", "a-renamed.txt", "b.txt", "sub/b.txt", "protected.txt")
		}},
	)
}

// hmacKeyEnv is the environment variable holding the key for protected files.
const hmacKeyEnv = "TF_FILE_HMAC_SECRET_KEY"

// requirePlanRejected fails the step unless a plan, run with args, errors with a message containing want.
// Terraform wraps diagnostics, so whitespace runs in the output compare as single spaces.
func requirePlanRejected(t *testing.T, w *lifecycle.Workspace, want string, args ...string) {
	t.Helper()
	out, err := w.PlanE(args...)
	if err == nil {
		t.Fatalf("plan succeeded, want it rejected with %q", want)
	}
	if !strings.Contains(strings.Join(strings.Fields(out), " "), want) {
		t.Errorf("plan output does not contain %q:\n%s", want, out)
	}
}

// TestLifecycleFileLocalProtectedEnv checks that a protected file whose key
// comes from the environment fails plan and apply when it is created, changed
// or destroyed unless the environment holds the key that verifies its id, and
// that plans leaving it unchanged don't need the key.
func TestLifecycleFileLocalProtectedEnv(t *testing.T) {
	t.Parallel()
	ws := lifecycle.New(t)
	const key = "env-key"
	p := fileLocal{label: "p", dir: "local.dir", name: "p.txt", contents: "env secret"}
	p.extra = fmt.Sprintf("  protected = true\n  id        = %q\n", lifecycle.HMAC(p.contents, key))
	cfg := func(f fileLocal) string { return f.hcl() }

	ws.Steps(
		lifecycle.Step{Name: "create without the key fails plan and apply", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Setenv(hmacKeyEnv, "")
			w.Config(cfg(p))
			requirePlanRejected(t, w, "no hmac secret key was provided")
			if _, err := w.ApplyE(); err == nil {
				t.Fatal("apply succeeded without the key")
			}
			w.RequireAbsent("p.txt")
		}},
		lifecycle.Step{Name: "create with the wrong key fails plan", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Setenv(hmacKeyEnv, "wrong-key")
			requirePlanRejected(t, w, "doesn't match our calculations")
			w.RequireAbsent("p.txt")
		}},
		lifecycle.Step{Name: "create with the key succeeds", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Setenv(hmacKeyEnv, key)
			w.Apply()
			w.RequireFile("p.txt", "env secret", 0o600)
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "plan and apply without the key succeed when the file doesn't change", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Setenv(hmacKeyEnv, key) })
			w.Setenv(hmacKeyEnv, "")
			w.RequireNoChanges()
			if out, err := w.ApplyE(); err != nil {
				t.Fatalf("apply without changes failed without the key: %v\n%s", err, out)
			}
			w.RequireFile("p.txt", "env secret", 0o600)
			w.Setenv(hmacKeyEnv, key)
		}},
		lifecycle.Step{Name: "forced replacement without the key fails plan", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Setenv(hmacKeyEnv, key) })
			w.Setenv(hmacKeyEnv, "")
			requirePlanRejected(t, w, "no hmac secret key was provided", "-replace=file_local.p")
			w.RequireFile("p.txt", "env secret", 0o600)
			w.Setenv(hmacKeyEnv, key)
		}},
		lifecycle.Step{Name: "permissions change without the key fails plan", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Setenv(hmacKeyEnv, key); w.Config(cfg(p)) })
			changed := p
			changed.permissions = "0640"
			w.Config(cfg(changed))
			w.Setenv(hmacKeyEnv, "")
			requirePlanRejected(t, w, "existing file's id can't be verified")
			w.RequireFile("p.txt", "env secret", 0o600)
			w.Setenv(hmacKeyEnv, key)
			w.Config(cfg(p))
		}},
		lifecycle.Step{Name: "update without the key fails plan and apply", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Setenv(hmacKeyEnv, key); w.Config(cfg(p)) })
			changed := p
			changed.contents = "env secret two"
			changed.extra = fmt.Sprintf("  protected = true\n  id        = %q\n", lifecycle.HMAC(changed.contents, key))
			w.Config(cfg(changed))
			w.Setenv(hmacKeyEnv, "")
			requirePlanRejected(t, w, "existing file's id can't be verified")
			if _, err := w.ApplyE(); err == nil {
				t.Fatal("apply succeeded without the key")
			}
			w.RequireFile("p.txt", "env secret", 0o600)
			w.Setenv(hmacKeyEnv, key)
			w.Config(cfg(p))
		}},
		lifecycle.Step{Name: "drift without the key fails refresh, then the key restores the file", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Setenv(hmacKeyEnv, key); w.WriteFile("p.txt", "env secret", 0o600) })
			w.Setenv(hmacKeyEnv, "")
			w.WriteFile("p.txt", "tampered", 0o600)
			// A saved refresh would have stored the drifted contents with the old id, which no key verifies.
			if out, err := w.ApplyE("-refresh-only"); err == nil {
				t.Fatalf("refresh-only apply succeeded without the key:\n%s", out)
			} else if !strings.Contains(strings.Join(strings.Fields(out), " "), "changed outside Terraform") {
				t.Errorf("refresh-only output does not explain the drift:\n%s", out)
			}
			requirePlanRejected(t, w, "changed outside Terraform")
			w.RequireFile("p.txt", "tampered", 0o600)
			w.Setenv(hmacKeyEnv, key)
			lifecycle.RequireAction(t, w.Plan(), "file_local.p", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireFile("p.txt", "env secret", 0o600)
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "destroy without the key fails", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Setenv(hmacKeyEnv, key) })
			w.Setenv(hmacKeyEnv, "")
			if _, err := w.DestroyE(); err == nil {
				t.Fatal("destroy succeeded without the key")
			}
			w.RequireState("file_local.p")
			w.RequireFile("p.txt", "env secret", 0o600)
			w.Setenv(hmacKeyEnv, key)
		}},
		lifecycle.Step{Name: "destroy with the key succeeds", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Setenv(hmacKeyEnv, key)
			w.Destroy()
			w.RequireState()
			w.RequireAbsent("p.txt")
		}},
	)
}

// TestLifecycleFileLocalKeyArgumentRemoved checks a protected file whose hmac_secret_key argument
// is removed from the configuration after create: the key saved in state never authorizes a change,
// so a plan that leaves the file unchanged still succeeds, but changing or destroying the file needs
// the key in the environment variable.
func TestLifecycleFileLocalKeyArgumentRemoved(t *testing.T) {
	t.Parallel()
	ws := lifecycle.New(t)
	const key = "saved-key"
	p := fileLocal{label: "p", dir: "local.dir", name: "p.txt", contents: "saved secret", extra: protectedExtra(key, "saved secret")}
	withoutKey := func(f fileLocal) fileLocal {
		f.extra = fmt.Sprintf("  protected = true\n  id        = %q\n", lifecycle.HMAC(f.contents, key))
		return f
	}

	ws.Steps(
		lifecycle.Step{Name: "create with the key argument", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Setenv(hmacKeyEnv, "")
			w.Config(p.hcl())
			w.Apply()
			w.RequireFile("p.txt", "saved secret", 0o600)
		}},
		lifecycle.Step{Name: "removing the key argument plans no changes", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Config(withoutKey(p).hcl())
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "forced replacement rejects the key saved in state at plan time", Run: func(t *testing.T, w *lifecycle.Workspace) {
			// The unchanged plan returns early, but Terraform plans the new object of a
			// replacement again without the prior state, which needs a supplied key.
			requirePlanRejected(t, w, "no hmac secret key was provided", "-replace=file_local.p")
			if _, err := w.ApplyE("-replace=file_local.p"); err == nil {
				t.Fatal("forced replacement succeeded with only the key saved in state")
			}
			w.RequireState("file_local.p")
			w.RequireFile("p.txt", "saved secret", 0o600)
		}},
		lifecycle.Step{Name: "update rejects the key saved in state", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Config(withoutKey(p).hcl()) })
			changed := p
			changed.contents = "saved secret two"
			w.Config(withoutKey(changed).hcl())
			requirePlanRejected(t, w, "existing file's id can't be verified")
			if _, err := w.ApplyE(); err == nil {
				t.Fatal("apply succeeded with only the key saved in state")
			}
			w.RequireFile("p.txt", "saved secret", 0o600)
			w.Config(withoutKey(p).hcl())
		}},
		lifecycle.Step{Name: "update verifies with the key in the environment", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Setenv(hmacKeyEnv, "") })
			w.Setenv(hmacKeyEnv, key)
			p.contents = "saved secret two"
			w.Config(withoutKey(p).hcl())
			lifecycle.RequireAction(t, w.Plan(), "file_local.p", lifecycle.ActionUpdate)
			w.Apply()
			w.RequireFile("p.txt", "saved secret two", 0o600)
			w.RequireNoChanges()
			w.Setenv(hmacKeyEnv, "")
		}},
		lifecycle.Step{Name: "destroy rejects the key saved in state", Run: func(t *testing.T, w *lifecycle.Workspace) {
			if _, err := w.DestroyE(); err == nil {
				t.Fatal("destroy succeeded with only the key saved in state")
			}
			w.RequireState("file_local.p")
			w.RequireFile("p.txt", "saved secret two", 0o600)
		}},
		lifecycle.Step{Name: "destroy verifies with the key in the environment", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Setenv(hmacKeyEnv, key)
			w.Destroy()
			w.RequireState()
			w.RequireAbsent("p.txt")
		}},
	)
}

// requireApplyRejected fails the step unless an apply errors with a message containing want.
func requireApplyRejected(t *testing.T, w *lifecycle.Workspace, want string) {
	t.Helper()
	out, err := w.ApplyE()
	if err == nil {
		t.Fatalf("apply succeeded, want it rejected with %q", want)
	}
	if !strings.Contains(strings.Join(strings.Fields(out), " "), want) {
		t.Errorf("apply output does not contain %q:\n%s", want, out)
	}
}

// TestLifecycleFileLocalApplyTimeKeyUnprotected checks that a key on an unprotected file that is
// only known at apply time, so validation can't see it, fails the plan. The key forces a
// replacement, so a later failure would come after the old file was destroyed.
func TestLifecycleFileLocalApplyTimeKeyUnprotected(t *testing.T) {
	t.Parallel()
	ws := lifecycle.New(t)
	const rejected = "Key set on an unprotected file"
	// A new terraform_data's output is unknown until apply.
	keyFrom := func(label string) string {
		return fmt.Sprintf("resource \"terraform_data\" %q {\n  input = \"apply-time-key\"\n}\n\n", label)
	}
	u := fileLocal{label: "u", dir: "local.dir", name: "u.txt", contents: "plain"}
	// protected stays unset: setting it also requires an id.
	withKey := func(f fileLocal, label string) fileLocal {
		f.extra = fmt.Sprintf("  hmac_secret_key = terraform_data.%s.output\n", label)
		return f
	}

	ws.Steps(
		lifecycle.Step{Name: "create with an apply-time key fails plan and apply", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Setenv(hmacKeyEnv, "")
			w.Config(keyFrom("create") + withKey(u, "create").hcl())
			requirePlanRejected(t, w, rejected)
			requireApplyRejected(t, w, rejected)
			w.RequireAbsent("u.txt")
		}},
		lifecycle.Step{Name: "create without a key succeeds", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Config(u.hcl())
			w.Apply()
			w.RequireFile("u.txt", "plain", 0o600)
		}},
		lifecycle.Step{Name: "adding an apply-time key fails plan and apply and keeps the file", Run: func(t *testing.T, w *lifecycle.Workspace) {
			lifecycle.RestoreOnFailure(t, func() { w.Config(u.hcl()) })
			w.Config(keyFrom("update") + withKey(u, "update").hcl())
			requirePlanRejected(t, w, rejected)
			requireApplyRejected(t, w, rejected)
			w.RequireState("file_local.u")
			w.RequireFile("u.txt", "plain", 0o600)
			w.Config(u.hcl())
		}},
		lifecycle.Step{Name: "destroy removes the file", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Destroy()
			w.RequireState()
			w.RequireAbsent("u.txt")
		}},
	)
}

// TestLifecycleFileLocalApplyTimeProtectedWithKey checks that a key with a protected value that is
// only known at apply time fails the plan when an existing file would be replaced. protected
// forces a replacement, so if it resolved to false Create would reject the key only after the old
// file was destroyed. Creating a file destroys nothing, so Create can still reject it then.
func TestLifecycleFileLocalApplyTimeProtectedWithKey(t *testing.T) {
	t.Parallel()
	ws := lifecycle.New(t)
	const key = "known-key"
	// A new terraform_data's output is unknown until apply; it resolves to false.
	protectedFrom := func(label string) string {
		return fmt.Sprintf("resource \"terraform_data\" %q {\n  input = false\n}\n\n", label)
	}
	u := fileLocal{label: "u", dir: "local.dir", name: "u.txt", contents: "plain"}
	// Setting protected also requires an id.
	withApplyTimeProtected := func(f fileLocal, label string) fileLocal {
		f.extra = fmt.Sprintf("  protected       = terraform_data.%s.output\n  hmac_secret_key = %q\n  id              = %q\n",
			label, key, lifecycle.HMAC(f.contents, key))
		return f
	}

	ws.Steps(
		lifecycle.Step{Name: "create with a key and an apply-time protected is rejected by Create", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Setenv(hmacKeyEnv, "")
			w.Config(protectedFrom("create") + withApplyTimeProtected(u, "create").hcl())
			requireApplyRejected(t, w, "Key set on an unprotected file")
			w.RequireAbsent("u.txt")
		}},
		lifecycle.Step{Name: "create without a key succeeds", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Config(u.hcl())
			w.Apply()
			w.RequireFile("u.txt", "plain", 0o600)
		}},
		lifecycle.Step{Name: "replacing with a key and an apply-time protected fails plan and apply and keeps the file", Run: func(t *testing.T, w *lifecycle.Workspace) {
			const rejected = "Protected only known at apply time"
			lifecycle.RestoreOnFailure(t, func() { w.Config(u.hcl()) })
			w.Config(protectedFrom("replace") + withApplyTimeProtected(u, "replace").hcl())
			requirePlanRejected(t, w, rejected)
			requireApplyRejected(t, w, rejected)
			w.RequireState("file_local.u")
			w.RequireFile("u.txt", "plain", 0o600)
			w.Config(u.hcl())
		}},
		lifecycle.Step{Name: "destroy removes the file", Run: func(_ *testing.T, w *lifecycle.Workspace) {
			w.Destroy()
			w.RequireState()
			w.RequireAbsent("u.txt")
		}},
	)
}
