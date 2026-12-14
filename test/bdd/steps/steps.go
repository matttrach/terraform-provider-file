// Package steps is the shared step library for the provider's BDD features
// (features/**/*.feature). Steps are written in the terms a user of the
// provider would use; each scenario renders them to a terraform configuration
// and drives the terraform CLI through the lifecycle harness, in its own
// isolated workspace.
package steps

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/cucumber/godog"
	"github.com/rancher/terraform-provider-file/test/lifecycle"
)

// hmacKeyEnv is the environment variable that can hold the key for protected files.
const hmacKeyEnv = "TF_FILE_HMAC_SECRET_KEY"

// scenarioT adapts godog's per-scenario TestingT to lifecycle.TB. Failures
// fail the current step; cleanups run when the scenario ends.
type scenarioT struct {
	godog.TestingT
	cleanups []func()
}

func (s *scenarioT) Helper() {}

func (s *scenarioT) Cleanup(fn func()) { s.cleanups = append(s.cleanups, fn) }

func (s *scenarioT) cleanup() {
	for i := len(s.cleanups) - 1; i >= 0; i-- {
		s.cleanups[i]()
	}
	s.cleanups = nil
}

// scenario is the state of one running scenario.
type scenario struct {
	world
	t  *scenarioT
	ws *lifecycle.Workspace
	// envKey is the value of hmacKeyEnv for every terraform command.
	envKey string
	// out and err hold the result of the last command that was allowed to fail.
	out string
	err error
}

// Initialize registers the hooks and steps for one scenario. godog calls it
// once per scenario, so every scenario gets fresh state.
func Initialize(sc *godog.ScenarioContext) {
	s := &scenario{}
	sc.Before(func(ctx context.Context, p *godog.Scenario) (context.Context, error) {
		if issue := knownIssue(p); issue != "" && os.Getenv(lifecycle.KnownDefectsEnv) != "1" {
			godog.Logf(ctx, "KNOWN ISSUE %s: skipped (set %s=1 to run it)", issue, lifecycle.KnownDefectsEnv)
			return ctx, godog.ErrSkip
		}
		s.t = &scenarioT{TestingT: godog.T(ctx)}
		s.ws = lifecycle.New(s.t)
		s.dir = s.ws.Dir
		s.ws.Setenv(hmacKeyEnv, "")
		return ctx, nil
	})
	sc.After(func(ctx context.Context, _ *godog.Scenario, _ error) (context.Context, error) {
		if s.t != nil {
			s.t.cleanup()
		}
		// godog already reports the step error; returning it again would
		// report it a second time as a hook failure.
		return ctx, nil
	})
	registerCore(sc, s)
	registerFiles(sc, s)
	registerProtected(sc, s)
	registerSnapshots(sc, s)
	registerDirectories(sc, s)
}

// knownIssue returns the id of the known issue a scenario documents
// (@known-issue:KI-n, or "unnumbered" for a bare @known-issue), or "".
func knownIssue(p *godog.Scenario) string {
	for _, tag := range p.Tags {
		if tag.Name == "@known-issue" {
			return "unnumbered"
		}
		if id, ok := strings.CutPrefix(tag.Name, "@known-issue:"); ok {
			return id
		}
	}
	return ""
}

// configure writes the current configuration to the workspace.
func (s *scenario) configure() {
	s.ws.Setenv(hmacKeyEnv, s.envKey)
	s.ws.Config(s.hcl())
}

// attempt records the result of a command that is allowed to fail.
func (s *scenario) attempt(out string, err error) error {
	s.out, s.err = out, err
	return nil
}

func registerCore(sc *godog.ScenarioContext, s *scenario) {
	apply := func() error {
		s.configure()
		s.ws.Apply()
		return nil
	}
	sc.Step(`^I apply$`, apply)
	sc.Step(`^I applied$`, apply)
	sc.Step(`^applying succeeds$`, apply)
	sc.Step(`^I destroy$`, func() error {
		s.configure()
		s.ws.Destroy()
		return nil
	})
	sc.Step(`^I try to apply$`, func() error {
		s.configure()
		return s.attempt(s.ws.ApplyE())
	})
	sc.Step(`^I try to plan$`, func() error {
		s.configure()
		return s.attempt(s.ws.PlanE())
	})
	sc.Step(`^I try to destroy$`, func() error {
		s.configure()
		return s.attempt(s.ws.DestroyE())
	})
	sc.Step(`^it is rejected$`, func() error {
		if s.err == nil {
			return errors.New("terraform succeeded, want it rejected")
		}
		return nil
	})
	sc.Step(`^it is rejected with "([^"]*)"$`, func(want string) error {
		if s.err == nil {
			return fmt.Errorf("terraform succeeded, want it rejected with %q", want)
		}
		// Terraform wraps diagnostics, so whitespace runs compare as single spaces.
		if !strings.Contains(strings.Join(strings.Fields(s.out), " "), want) {
			return fmt.Errorf("terraform output does not contain %q:\n%s", want, s.out)
		}
		return nil
	})
	sc.Step(`^a new plan shows no changes$`, func() error {
		s.configure()
		s.ws.RequireNoChanges()
		return nil
	})
}

func registerFiles(sc *godog.ScenarioContext, s *scenario) {
	add := func(p, contents string) *file {
		f := &file{path: p, contents: contents}
		s.files = append(s.files, f)
		return f
	}
	sc.Step(`^a file "([^"]*)" containing "([^"]*)"$`, func(p, contents string) { add(p, contents) })
	sc.Step(`^a file "([^"]*)" containing "([^"]*)" with mode "([^"]*)"$`, func(p, contents, mode string) {
		add(p, contents).mode = mode
	})
	sc.Step(`^a file "([^"]*)" containing "([^"]*)" that I import$`, func(p, contents string) {
		add(p, contents).importIt = true
	})
	sc.Step(`^a file "([^"]*)" containing "([^"]*)" in that directory$`, func(p, contents string) error {
		if len(s.directories) == 0 {
			return errors.New("no directory was declared before this file")
		}
		add(p, contents).inDir = s.directories[len(s.directories)-1].path
		return nil
	})
	sc.Step(`^I read "([^"]*)" back$`, func(p string) error {
		f, err := s.managed(p)
		if err == nil {
			f.readBack = true
		}
		return err
	})
	sc.Step(`^"([^"]*)" exists on disk containing "([^"]*)"$`, s.writeOutside)
	sc.Step(`^"([^"]*)" exists on disk containing "([^"]*)" repeated (\d+) times$`, func(p, unit string, n int) error {
		return s.writeOutside(p, strings.Repeat(unit, n))
	})
	sc.Step(`^someone changes "([^"]*)" to "([^"]*)"$`, func(p, contents string) error {
		mode := os.FileMode(0o600)
		if info, err := os.Stat(s.ws.Path(p)); err == nil {
			mode = info.Mode().Perm()
		}
		s.ws.WriteFile(p, contents, mode)
		return nil
	})
	sc.Step(`^someone changes the mode of "([^"]*)" to "([^"]*)"$`, func(p, mode string) error {
		m, err := parseMode(mode)
		if err == nil {
			s.ws.Chmod(p, m)
		}
		return err
	})
	sc.Step(`^someone deletes "([^"]*)"$`, func(p string) { s.ws.Remove(p) })
	sc.Step(`^I change "([^"]*)" to "([^"]*)"$`, func(p, contents string) error {
		f, err := s.managed(p)
		if err == nil {
			f.contents = contents
		}
		return err
	})
	sc.Step(`^I import "([^"]*)" with the command line$`, func(p string) error {
		f, err := s.managed(p)
		if err != nil {
			return err
		}
		s.configure()
		s.ws.Import("file_local."+f.label(), s.ws.Path(p))
		return nil
	})
	sc.Step(`^a server whose address is "([^"]*)" and user is "([^"]*)"$`, func(ip, user string) {
		s.server = &server{ip: ip, user: user}
	})
	sc.Step(`^a file "([^"]*)" recording the server's address and user$`, func(p string) { add(p, "").fromServer = true })
	sc.Step(`^the server's address changes to "([^"]*)"$`, func(ip string) error {
		if s.server == nil {
			return errors.New("no server was declared")
		}
		s.server.ip = ip
		return nil
	})

	sc.Step(`^"([^"]*)" contains "([^"]*)"$`, func(p, want string) error {
		got, err := s.read(p)
		if err == nil && got != want {
			err = fmt.Errorf("%s contains %q, want %q", p, got, want)
		}
		return err
	})
	sc.Step(`^"([^"]*)" mentions "([^"]*)"$`, func(p, want string) error {
		got, err := s.read(p)
		if err == nil && !strings.Contains(got, want) {
			err = fmt.Errorf("%s contains %q, which does not mention %q", p, got, want)
		}
		return err
	})
	sc.Step(`^"([^"]*)" has mode "([^"]*)"$`, func(p, mode string) error {
		want, err := parseMode(mode)
		if err != nil {
			return err
		}
		info, err := os.Stat(s.ws.Path(p))
		if err != nil {
			return err
		}
		if got := info.Mode().Perm(); got != want {
			return fmt.Errorf("%s has mode %#o, want %#o", p, got, want)
		}
		return nil
	})
	sc.Step(`^"([^"]*)" does not exist$`, func(p string) error {
		if _, err := os.Stat(s.ws.Path(p)); !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("%s exists, want it absent (stat: %v)", p, err)
		}
		return nil
	})
	sc.Step(`^"([^"]*)" records the address "([^"]*)" and user "([^"]*)"$`, func(p, ip, user string) error {
		got, err := s.read(p)
		if err != nil {
			return err
		}
		var info struct {
			IP   string `json:"ip"`
			User string `json:"user"`
		}
		if err := json.Unmarshal([]byte(got), &info); err != nil {
			return fmt.Errorf("%s is not the JSON record of a server: %w\n%s", p, err, got)
		}
		if info.IP != ip || info.User != user {
			return fmt.Errorf("%s records %s@%s, want %s@%s", p, info.User, info.IP, user, ip)
		}
		return nil
	})
	sc.Step(`^reading "([^"]*)" back gives "([^"]*)"$`, func(p, want string) error {
		f, err := s.managed(p)
		if err != nil {
			return err
		}
		if got := s.ws.Output("read_" + f.label()); got != want {
			return fmt.Errorf("reading %s back gives %q, want %q", p, got, want)
		}
		return nil
	})
	sc.Step(`^Terraform manages "([^"]*)"$`, func(p string) error {
		f, err := s.managed(p)
		if err != nil {
			return err
		}
		address := "file_local." + f.label()
		for _, got := range s.ws.StateList() {
			if got == address {
				return nil
			}
		}
		return fmt.Errorf("%s (%s) is not in the state", p, address)
	})
}

func registerProtected(sc *godog.ScenarioContext, s *scenario) {
	protect := func(p, contents, key string) *file {
		f := &file{path: p, contents: contents, protected: true, signKey: key}
		s.files = append(s.files, f)
		return f
	}
	sc.Step(`^a protected file "([^"]*)" containing "([^"]*)" with the key "([^"]*)" in my configuration$`, func(p, contents, key string) {
		protect(p, contents, key).keyInConfig = true
	})
	sc.Step(`^a protected file "([^"]*)" containing "([^"]*)" with the key "([^"]*)" in my environment$`, func(p, contents, key string) {
		protect(p, contents, key)
		s.envKey = key
	})
	sc.Step(`^a protected file "([^"]*)" containing "([^"]*)" signed with the key "([^"]*)"$`, func(p, contents, key string) {
		protect(p, contents, key)
	})
	sc.Step(`^my environment holds the key "([^"]*)"$`, func(key string) { s.envKey = key })
	sc.Step(`^I no longer have the key$`, func() { s.envKey = "" })
	sc.Step(`^I remove the key from my configuration$`, func() {
		for _, f := range s.files {
			f.keyInConfig = false
		}
	})
	sc.Step(`^I change "([^"]*)" to "([^"]*)" without updating its id$`, func(p, contents string) error {
		f, err := s.managed(p)
		if err == nil {
			f.staleID = f.id()
			f.contents = contents
		}
		return err
	})
}

func registerSnapshots(sc *godog.ScenarioContext, s *scenario) {
	add := func(name, p, trigger string) *snapshot {
		snap := &snapshot{name: name, path: p, trigger: trigger}
		s.snapshots = append(s.snapshots, snap)
		return snap
	}
	sc.Step(`^a snapshot of "([^"]*)" refreshed by "([^"]*)"$`, func(p, trigger string) { add(p, p, trigger) })
	sc.Step(`^a compressed snapshot of "([^"]*)" refreshed by "([^"]*)"$`, func(p, trigger string) {
		add(p, p, trigger).compress = true
	})
	sc.Step(`^(?:a|I add a) snapshot "([^"]*)" of "([^"]*)" refreshed by "([^"]*)"$`, func(name, p, trigger string) {
		add(name, p, trigger)
	})
	sc.Step(`^"([^"]*)" is restored from its snapshot$`, func(p string) error {
		if s.snapshot(p) == nil {
			return fmt.Errorf("no snapshot of %s was declared", p)
		}
		f := s.file(p)
		if f == nil {
			f = &file{path: p}
			s.files = append(s.files, f)
		}
		f.restoreFrom = p
		return nil
	})
	sc.Step(`^I change the trigger of the snapshot of "([^"]*)" to "([^"]*)"$`, func(name, trigger string) error {
		snap, err := s.snap(name)
		if err == nil {
			snap.trigger = trigger
		}
		return err
	})
	holds := func(name, want string) error {
		got, err := s.snapshotData(name)
		if err == nil && got != want {
			err = fmt.Errorf("the snapshot %q holds %q, want %q", name, got, want)
		}
		return err
	}
	sc.Step(`^the snapshot (?:of )?"([^"]*)" holds "([^"]*)"$`, holds)
	sc.Step(`^the snapshot (?:of )?"([^"]*)" holds "([^"]*)" repeated (\d+) times$`, func(name, unit string, n int) error {
		return holds(name, strings.Repeat(unit, n))
	})
	sc.Step(`^the snapshot (?:of )?"([^"]*)" mentions "([^"]*)"$`, func(name, want string) error {
		got, err := s.snapshotData(name)
		if err == nil && !strings.Contains(got, want) {
			err = fmt.Errorf("the snapshot %q holds %q, which does not mention %q", name, got, want)
		}
		return err
	})
	sc.Step(`^the snapshot of "([^"]*)" is smaller than the file$`, func(name string) error {
		snap, err := s.snap(name)
		if err != nil {
			return err
		}
		size, err := strconv.Atoi(s.ws.Output("snapshot_size_" + snap.label()))
		if err != nil {
			return fmt.Errorf("reading the snapshot size: %w", err)
		}
		info, err := os.Stat(s.ws.Path(snap.path))
		if err != nil {
			return err
		}
		if int64(size) >= info.Size() {
			return fmt.Errorf("the snapshot of %s is %d bytes, the file %d bytes", snap.path, size, info.Size())
		}
		return nil
	})
}

func registerDirectories(sc *godog.ScenarioContext, s *scenario) {
	sc.Step(`^a directory "([^"]*)"$`, func(p string) { s.directories = append(s.directories, &directory{path: p}) })
	sc.Step(`^the directory "([^"]*)" already exists$`, func(p string) { s.ws.Mkdir(p, 0o755) })
	sc.Step(`^I list the directory "([^"]*)"$`, func(p string) error {
		d, err := s.dirNamed(p)
		if err == nil {
			d.listed = true
		}
		return err
	})
	sc.Step(`^I record the listing of "([^"]*)" in "([^"]*)"$`, func(dir, p string) error {
		d, err := s.dirNamed(dir)
		if err != nil {
			return err
		}
		d.listed = true
		s.files = append(s.files, &file{path: p, listingOf: dir})
		return nil
	})
	sc.Step(`^the directory "([^"]*)" exists$`, func(p string) error {
		info, err := os.Stat(s.ws.Path(p))
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fmt.Errorf("%s is not a directory", p)
		}
		return nil
	})
	sc.Step(`^the listing of "([^"]*)" names "([^"]*)" and "([^"]*)"$`, func(dir, a, b string) error {
		d, err := s.dirNamed(dir)
		if err != nil {
			return err
		}
		var names []string
		out := s.ws.Output("listing_" + d.label())
		if err := json.Unmarshal([]byte(out), &names); err != nil {
			return fmt.Errorf("parsing the listing of %s: %w\n%s", dir, err, out)
		}
		for _, want := range []string{a, b} {
			found := false
			for _, name := range names {
				found = found || name == want
			}
			if !found {
				return fmt.Errorf("the listing of %s is %v, which does not name %s", dir, names, want)
			}
		}
		return nil
	})
}

// managed returns the declared file at p.
func (s *scenario) managed(p string) (*file, error) {
	if f := s.file(p); f != nil {
		return f, nil
	}
	return nil, fmt.Errorf("no file %s was declared", p)
}

func (s *scenario) snap(name string) (*snapshot, error) {
	if snap := s.snapshot(name); snap != nil {
		return snap, nil
	}
	return nil, fmt.Errorf("no snapshot %q was declared", name)
}

func (s *scenario) dirNamed(p string) (*directory, error) {
	if d := s.directory(p); d != nil {
		return d, nil
	}
	return nil, fmt.Errorf("no directory %s was declared", p)
}

func (s *scenario) snapshotData(name string) (string, error) {
	snap, err := s.snap(name)
	if err != nil {
		return "", err
	}
	return s.ws.Output("snapshot_" + snap.label()), nil
}

// writeOutside writes a file the way another tool would, outside terraform.
func (s *scenario) writeOutside(p, contents string) error {
	if dir := path.Dir(p); dir != "." {
		s.ws.Mkdir(dir, 0o755)
	}
	s.ws.WriteFile(p, contents, 0o600)
	return nil
}

func (s *scenario) read(p string) (string, error) {
	data, err := os.ReadFile(filepath.Join(s.ws.Dir, filepath.FromSlash(p)))
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func parseMode(mode string) (os.FileMode, error) {
	m, err := strconv.ParseUint(mode, 8, 32)
	if err != nil {
		return 0, fmt.Errorf("mode %q is not octal: %w", mode, err)
	}
	return os.FileMode(m), nil
}
