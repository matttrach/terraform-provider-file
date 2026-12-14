// Package lifecycle drives the terraform CLI through the permutations a user
// exercises over a resource's life: full apply, idempotent re-plan, targeted
// apply, forced replacement, configuration changes, drift, import, targeted
// destroy and full destroy.
//
// Each Workspace is an isolated terraform working directory with its own
// state, CLI configuration and data directory, so lifecycle tests can run in
// parallel. The CLI configuration points the rancher/file provider at the
// binary that `make build` writes to <repo>/bin, so no registry is involved.
package lifecycle

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/gruntwork-io/terratest/modules/terraform"
	terratesting "github.com/gruntwork-io/terratest/modules/testing"
	util "github.com/rancher/terraform-provider-file/test"
)

// TB is the part of testing.TB that a Workspace reports to. *testing.T
// implements it; the BDD suites (test/bdd) adapt godog's per-scenario
// TestingT to it, so the same harness drives both.
type TB interface {
	terratesting.TestingT
	Helper()
	Logf(format string, args ...any)
	Cleanup(fn func())
}

// Plan exit codes from `terraform plan -detailed-exitcode`.
const (
	PlanNoChanges = 0
	PlanChanges   = 2
)

// Action names returned by Action and accepted by RequireAction.
const (
	ActionCreate  = "create"
	ActionUpdate  = "update"
	ActionReplace = "replace"
	ActionDelete  = "delete"
	ActionNoOp    = "no-op"
	ActionAbsent  = "absent"
)

const terraformBlock = `terraform {
  required_providers {
    file = {
      source = "rancher/file"
    }
  }
}
`

// Workspace is an isolated terraform working directory.
type Workspace struct {
	t TB
	// Dir is the absolute directory that test configurations manage files in.
	// Configurations reference it as local.dir.
	Dir string
	// ConfigDir is the terraform working directory holding main.tf and the state.
	ConfigDir string
	base      string
	planFile  string
	options   *terraform.Options
}

// New creates a workspace under <repo>/test/data and removes it, after a
// best-effort destroy, when the test finishes.
func New(t TB) *Workspace {
	t.Helper()
	repoRoot, err := util.GetRepoRoot(t)
	if err != nil {
		t.Fatalf("getting repository root: %v", err)
	}
	id := util.GetID()
	if err := util.Setup(t, id, filepath.Join("test", "data")); err != nil {
		t.Fatalf("creating test data directory: %v", err)
	}
	base := filepath.Join(repoRoot, "test", "data", id)
	ws := &Workspace{
		t:         t,
		Dir:       filepath.Join(base, "files"),
		ConfigDir: filepath.Join(base, "config"),
		base:      base,
		planFile:  filepath.Join(base, "plan.out"),
	}
	for _, dir := range []string{ws.Dir, ws.ConfigDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("creating %s: %v", dir, err)
		}
	}
	cliConfig := filepath.Join(base, ".terraformrc")
	rc := fmt.Sprintf("provider_installation {\n  dev_overrides {\n    \"rancher/file\" = %q\n  }\n  direct {}\n}\n", filepath.Join(repoRoot, "bin"))
	if err := os.WriteFile(cliConfig, []byte(rc), 0o600); err != nil {
		t.Fatalf("writing CLI configuration: %v", err)
	}
	ws.options = terraform.WithDefaultRetryableErrors(t, &terraform.Options{
		TerraformDir: ws.ConfigDir,
		EnvVars: map[string]string{
			"TF_DATA_DIR":        filepath.Join(base, ".terraform"),
			"TF_CLI_CONFIG_FILE": cliConfig,
			"TF_IN_AUTOMATION":   "1",
		},
		RetryableTerraformErrors: util.GetRetryableTerraformErrors(),
		NoColor:                  true,
	})
	t.Cleanup(func() {
		if _, err := os.Stat(filepath.Join(ws.ConfigDir, "main.tf")); err == nil {
			if _, err := ws.run("destroy", "-auto-approve", "-input=false"); err != nil {
				t.Logf("cleanup destroy failed: %v", err)
			}
		}
		if err := os.RemoveAll(base); err != nil {
			t.Logf("removing %s: %v", base, err)
		}
	})
	return ws
}

// Setenv sets an environment variable for every terraform command the
// workspace runs.
func (w *Workspace) Setenv(key, value string) {
	w.options.EnvVars[key] = value
}

// Config replaces the workspace configuration. The terraform block and
// `local.dir` (the absolute path of Dir) are added automatically.
func (w *Workspace) Config(hcl string) {
	w.t.Helper()
	contents := terraformBlock + fmt.Sprintf("\nlocals {\n  dir = %q\n}\n\n", w.Dir) + hcl
	if err := os.WriteFile(filepath.Join(w.ConfigDir, "main.tf"), []byte(contents), 0o600); err != nil {
		w.t.Fatalf("writing main.tf: %v", err)
	}
}

// Apply runs `terraform apply` with extra arguments such as -target or
// -replace, failing the test on error.
func (w *Workspace) Apply(args ...string) string {
	w.t.Helper()
	out, err := w.ApplyE(args...)
	if err != nil {
		w.t.Fatalf("terraform apply %v: %v", args, err)
	}
	return out
}

// ApplyE runs `terraform apply` and returns its output and error.
func (w *Workspace) ApplyE(args ...string) (string, error) {
	return w.run(append([]string{"apply", "-auto-approve", "-input=false"}, args...)...)
}

// Destroy runs `terraform destroy`; pass -target arguments for a targeted destroy.
func (w *Workspace) Destroy(args ...string) string {
	w.t.Helper()
	out, err := w.DestroyE(args...)
	if err != nil {
		w.t.Fatalf("terraform destroy %v: %v", args, err)
	}
	return out
}

// DestroyE runs `terraform destroy` and returns its output and error.
func (w *Workspace) DestroyE(args ...string) (string, error) {
	return w.run(append([]string{"destroy", "-auto-approve", "-input=false"}, args...)...)
}

// Import runs `terraform import <address> <id>`.
func (w *Workspace) Import(address, id string) string {
	w.t.Helper()
	out, err := w.ImportE(address, id)
	if err != nil {
		w.t.Fatalf("terraform import %s %s: %v", address, id, err)
	}
	return out
}

// ImportE runs `terraform import <address> <id>` and returns its output and error.
func (w *Workspace) ImportE(address, id string) (string, error) {
	return w.run("import", "-input=false", address, id)
}

// Plan runs `terraform plan` and returns the parsed plan.
func (w *Workspace) Plan(args ...string) *terraform.PlanStruct {
	w.t.Helper()
	if _, _, err := w.planExitCode(append(args, "-out="+w.planFile)...); err != nil {
		w.t.Fatalf("terraform plan %v: %v", args, err)
	}
	out, err := terraform.RunTerraformCommandAndGetStdoutE(w.t, w.options, "show", "-no-color", "-json", w.planFile)
	if err != nil {
		w.t.Fatalf("terraform show %s: %v", w.planFile, err)
	}
	plan, err := terraform.ParsePlanJSON(out)
	if err != nil {
		w.t.Fatalf("parsing plan JSON: %v", err)
	}
	return plan
}

// PlanE runs `terraform plan` and returns its output and error, for steps
// that expect the plan to fail.
func (w *Workspace) PlanE(args ...string) (string, error) {
	_, out, err := w.planExitCode(args...)
	return out, err
}

// PlanExitCode runs `terraform plan -detailed-exitcode` and returns
// PlanNoChanges or PlanChanges, failing the test if the plan errors.
func (w *Workspace) PlanExitCode(args ...string) int {
	w.t.Helper()
	code, out, err := w.planExitCode(args...)
	if err != nil {
		w.t.Fatalf("terraform plan %v: %v\n%s", args, err, out)
	}
	return code
}

// RequireNoChanges fails the test unless a plan reports no changes.
func (w *Workspace) RequireNoChanges() {
	w.t.Helper()
	code, out, err := w.planExitCode()
	if err != nil {
		w.t.Fatalf("terraform plan: %v\n%s", err, out)
	}
	if code != PlanNoChanges {
		w.t.Fatalf("expected an empty plan, got changes:\n%s", out)
	}
}

func (w *Workspace) planExitCode(args ...string) (int, string, error) {
	all := append([]string{"plan", "-input=false", "-no-color", "-detailed-exitcode"}, args...)
	stdout, stderr, code, err := terraform.RunTerraformCommandAndGetStdOutErrCodeE(w.t, w.options, all...)
	out := stdout + stderr
	switch code {
	case PlanNoChanges, PlanChanges:
		return code, out, nil
	}
	if err == nil {
		err = fmt.Errorf("unexpected exit code %d", code)
	}
	return code, out, fmt.Errorf("%w\n%s", err, out)
}

// StateList returns the resource addresses in state.
func (w *Workspace) StateList() []string {
	w.t.Helper()
	out, err := terraform.RunTerraformCommandAndGetStdoutE(w.t, w.options, "state", "list")
	if err != nil {
		// An absent state file is an empty state.
		if strings.Contains(err.Error(), "No state file was found") {
			return nil
		}
		w.t.Fatalf("terraform state list: %v", err)
	}
	var addresses []string
	for _, line := range strings.Split(out, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			addresses = append(addresses, line)
		}
	}
	return addresses
}

// RequireState fails the test unless state holds exactly the given addresses.
func (w *Workspace) RequireState(addresses ...string) {
	w.t.Helper()
	got := w.StateList()
	want := slices.Clone(addresses)
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		w.t.Fatalf("state = %v, want %v", got, want)
	}
}

// Output returns the raw value of a root module output.
func (w *Workspace) Output(name string) string {
	w.t.Helper()
	out, err := terraform.RunTerraformCommandAndGetStdoutE(w.t, w.options, "output", "-no-color", "-raw", name)
	if err != nil {
		w.t.Fatalf("terraform output %s: %v", name, err)
	}
	return out
}

// run executes a terraform subcommand. -no-color goes straight after the
// subcommand because commands such as import stop parsing flags at the first
// positional argument.
func (w *Workspace) run(args ...string) (string, error) {
	all := append([]string{args[0], "-no-color"}, args[1:]...)
	return terraform.RunTerraformCommandE(w.t, w.options, all...)
}

// withT returns a copy of the workspace that reports failures to t, so that
// steps running as subtests fail the subtest rather than the parent.
func (w *Workspace) withT(t *testing.T) *Workspace {
	c := *w
	c.t = t
	return &c
}

// Action summarizes the planned change for a resource address.
func Action(plan *terraform.PlanStruct, address string) string {
	change, ok := plan.ResourceChangesMap[address]
	if !ok || change.Change == nil {
		return ActionAbsent
	}
	actions := change.Change.Actions
	switch {
	case actions.Replace():
		return ActionReplace
	case actions.Create():
		return ActionCreate
	case actions.Update():
		return ActionUpdate
	case actions.Delete():
		return ActionDelete
	case actions.NoOp():
		return ActionNoOp
	}
	return fmt.Sprintf("%v", actions)
}

// RequireAction fails the test unless the plan holds the wanted action for address.
func RequireAction(t TB, plan *terraform.PlanStruct, address, want string) {
	t.Helper()
	if got := Action(plan, address); got != want {
		t.Fatalf("planned action for %s = %s, want %s", address, got, want)
	}
}

// Path returns the absolute path of a file under Dir.
func (w *Workspace) Path(rel string) string {
	return filepath.Join(w.Dir, rel)
}

// Exists reports whether a path under Dir exists.
func (w *Workspace) Exists(rel string) bool {
	w.t.Helper()
	_, err := os.Stat(w.Path(rel))
	if err == nil {
		return true
	}
	if errors.Is(err, os.ErrNotExist) {
		return false
	}
	w.t.Fatalf("stat %s: %v", rel, err)
	return false
}

// RequireFile fails the test unless the file under Dir has the given contents and mode.
func (w *Workspace) RequireFile(rel, contents string, mode os.FileMode) {
	w.t.Helper()
	info, err := os.Stat(w.Path(rel))
	if err != nil {
		w.t.Fatalf("stat %s: %v", rel, err)
	}
	if got := info.Mode().Perm(); got != mode {
		w.t.Errorf("mode of %s = %#o, want %#o", rel, got, mode)
	}
	data, err := os.ReadFile(w.Path(rel))
	if err != nil {
		w.t.Fatalf("reading %s: %v", rel, err)
	}
	if string(data) != contents {
		w.t.Errorf("contents of %s = %q, want %q", rel, data, contents)
	}
}

// RequireDir fails the test unless the directory under Dir exists with the given mode.
func (w *Workspace) RequireDir(rel string, mode os.FileMode) {
	w.t.Helper()
	info, err := os.Stat(w.Path(rel))
	if err != nil {
		w.t.Fatalf("stat %s: %v", rel, err)
	}
	if !info.IsDir() {
		w.t.Fatalf("%s is not a directory", rel)
	}
	if got := info.Mode().Perm(); got != mode {
		w.t.Errorf("mode of %s = %#o, want %#o", rel, got, mode)
	}
}

// RequireAbsent fails the test if any of the paths under Dir exist.
func (w *Workspace) RequireAbsent(rels ...string) {
	w.t.Helper()
	for _, rel := range rels {
		if w.Exists(rel) {
			w.t.Errorf("%s exists, want it removed", rel)
		}
	}
}

// WriteFile writes a file under Dir outside of terraform, to simulate drift.
func (w *Workspace) WriteFile(rel, contents string, mode os.FileMode) {
	w.t.Helper()
	if err := os.WriteFile(w.Path(rel), []byte(contents), mode); err != nil {
		w.t.Fatalf("writing %s: %v", rel, err)
	}
	if err := os.Chmod(w.Path(rel), mode); err != nil {
		w.t.Fatalf("chmod %s: %v", rel, err)
	}
}

// Chmod changes a mode under Dir outside of terraform, to simulate drift.
func (w *Workspace) Chmod(rel string, mode os.FileMode) {
	w.t.Helper()
	if err := os.Chmod(w.Path(rel), mode); err != nil {
		w.t.Fatalf("chmod %s: %v", rel, err)
	}
}

// Mkdir creates a directory under Dir outside of terraform.
func (w *Workspace) Mkdir(rel string, mode os.FileMode) {
	w.t.Helper()
	if err := os.MkdirAll(w.Path(rel), mode); err != nil {
		w.t.Fatalf("creating %s: %v", rel, err)
	}
}

// Remove deletes a path under Dir outside of terraform, to simulate drift.
func (w *Workspace) Remove(rel string) {
	w.t.Helper()
	if err := os.RemoveAll(w.Path(rel)); err != nil {
		w.t.Fatalf("removing %s: %v", rel, err)
	}
}

// Steps runs named steps in order as subtests and stops at the first failure,
// since every lifecycle step depends on the state the previous one left. It
// needs a workspace created with a *testing.T, which can run subtests.
func (w *Workspace) Steps(steps ...Step) {
	w.t.Helper()
	parent, ok := w.t.(*testing.T)
	if !ok {
		w.t.Fatalf("Steps needs a workspace created with a *testing.T, got %T", w.t)
		return
	}
	for _, step := range steps {
		ok := parent.Run(step.Name, func(t *testing.T) {
			if step.KnownDefect != "" {
				skipKnownDefect(t, step.KnownDefect)
			}
			step.Run(t, w.withT(t))
			if step.KnownDefect != "" && !t.Failed() {
				t.Logf("KNOWN DEFECT DID NOT REPRODUCE: %s", step.KnownDefect)
			}
		})
		// A step that documents a known defect does not block the rest: its
		// configuration is rewritten by the next step anyway.
		if !ok && step.KnownDefect == "" {
			w.t.Fatalf("step %q failed; skipping the remaining steps", step.Name)
		}
	}
}

// Step is one named lifecycle step. Run receives the subtest and a view of
// the workspace that reports failures to it.
type Step struct {
	Name string
	// KnownDefect, when set, describes a product defect the step exposes and
	// where its fix is tracked. The step is skipped, with that description in
	// the report, unless KnownDefectsEnv is "1".
	KnownDefect string
	Run         func(t *testing.T, w *Workspace)
}
