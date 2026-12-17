// Command goengine is the Go analysis backend for tools/rulecheck.
//
// It reads a single JSON request from stdin, runs one analysis command, and
// writes a JSON response with the findings to stdout. Output is sorted so that
// identical inputs always produce byte-identical output.
//
// Usage:
//
//	goengine remote-call-retry < request.json
//	goengine coverage < request.json
//	goengine test-size < request.json
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"
)

// Request is the JSON document read from stdin.
type Request struct {
	// Dir is the absolute path of the Go module root to analyze.
	Dir string `json:"dir"`
	// Files lists the in-scope Go files, relative to Dir, using forward slashes.
	Files []string `json:"files"`
	// Rule is the rule ID stamped onto every finding.
	Rule string `json:"rule"`
	// Sinks lists fully qualified functions that perform remote calls
	// (types.Func.FullName format, e.g. "(*net/http.Client).Do").
	Sinks []string `json:"sinks,omitempty"`
	// ApprovedHelpers lists fully qualified retry helpers (e.g. "example.com/m/retry.Do").
	ApprovedHelpers []string `json:"approvedHelpers,omitempty"`
	// Profile is the absolute path of a coverage profile written by `go test -coverprofile`.
	Profile string `json:"profile,omitempty"`
	// TierTags lists the build tags that mark a test file as medium or large (test-size).
	TierTags []string `json:"tierTags,omitempty"`
	// TieredRoots lists directories (relative to Dir) whose tests must all carry a tier tag.
	TieredRoots []string `json:"tieredRoots,omitempty"`
	// ForbiddenImports lists import paths small tests may not use ("/..." suffix = prefix match).
	ForbiddenImports []string `json:"forbiddenImports,omitempty"`
	// ForbiddenCalls lists package functions small tests may not call (e.g. "os.WriteFile").
	ForbiddenCalls []string `json:"forbiddenCalls,omitempty"`
	// ForbiddenMethods lists method names small tests may not call on any receiver (e.g. "TempDir").
	ForbiddenMethods []string `json:"forbiddenMethods,omitempty"`
}

// Finding is a single rule violation.
type Finding struct {
	Rule    string `json:"rule"`
	File    string `json:"file"`
	Line    int    `json:"line"`
	Col     int    `json:"col"`
	Symbol  string `json:"symbol"`
	Detail  string `json:"detail"`
	Message string `json:"message"`
}

// Response is the JSON document written to stdout.
type Response struct {
	Findings []Finding `json:"findings"`
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) != 1 {
		fmt.Fprintln(stderr, "usage: goengine <remote-call-retry|coverage|test-size> < request.json")
		return 2
	}
	var req Request
	if err := json.NewDecoder(stdin).Decode(&req); err != nil {
		fmt.Fprintf(stderr, "goengine: invalid request: %v\n", err)
		return 2
	}

	var (
		findings []Finding
		err      error
	)
	switch args[0] {
	case "remote-call-retry":
		findings, err = remoteCallRetry(req)
	case "coverage":
		findings, err = coverage(req)
	case "test-size":
		findings, err = testSize(req)
	default:
		fmt.Fprintf(stderr, "goengine: unknown command %q\n", args[0])
		return 2
	}
	if err != nil {
		fmt.Fprintf(stderr, "goengine: %s: %v\n", args[0], err)
		return 1
	}

	sortFindings(findings)
	if findings == nil {
		findings = []Finding{}
	}
	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(Response{Findings: findings}); err != nil {
		fmt.Fprintf(stderr, "goengine: writing response: %v\n", err)
		return 1
	}
	return 0
}

func sortFindings(findings []Finding) {
	sort.SliceStable(findings, func(i, j int) bool {
		a, b := findings[i], findings[j]
		if a.File != b.File {
			return a.File < b.File
		}
		if a.Line != b.Line {
			return a.Line < b.Line
		}
		if a.Col != b.Col {
			return a.Col < b.Col
		}
		return a.Detail < b.Detail
	})
}
