package steps

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/cucumber/godog"
	util "github.com/rancher/terraform-provider-file/test"
)

// defaultConcurrency is how many scenarios run at once when BDD_CONCURRENCY
// is not set. Every scenario has its own workspace, so they are independent.
const defaultConcurrency = 4

// Run runs every feature file under dir (relative to the repository root) as
// subtests of t, one subtest per scenario.
//
// BDD_TAGS filters scenarios with a godog tag expression (for example
// "@feature:protected-files" or "@usecase:import"); BDD_CONCURRENCY sets how
// many scenarios run at once.
func Run(t *testing.T, dir string) {
	t.Helper()
	root, err := util.GetRepoRoot(t)
	if err != nil {
		t.Fatalf("finding the repository root: %v", err)
	}
	concurrency := defaultConcurrency
	if v := os.Getenv("BDD_CONCURRENCY"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			t.Fatalf("BDD_CONCURRENCY must be a positive integer, got %q", v)
		}
		concurrency = n
	}
	suite := godog.TestSuite{
		Name:                filepath.Base(dir),
		ScenarioInitializer: Initialize,
		Options: &godog.Options{
			Format:      "pretty",
			Paths:       []string{filepath.Join(root, filepath.FromSlash(dir))},
			Strict:      true,
			TestingT:    t,
			Concurrency: concurrency,
			Tags:        os.Getenv("BDD_TAGS"),
			NoColors:    true,
		},
	}
	if status := suite.Run(); status != 0 {
		t.Fatalf("godog exited with status %d", status)
	}
}
