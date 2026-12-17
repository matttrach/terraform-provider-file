package main

import (
	"errors"
	"fmt"
	"go/ast"
	"go/build/constraint"
	"go/parser"
	"go/token"
	"path"
	"path/filepath"
	"strconv"
	"strings"
)

// testSize enforces the Google SET test-size taxonomy on Go test files:
//
//   - small tests have no tier build tag and must stay in-process: they may not import packages
//     that reach the network or other processes, nor call functions that touch the filesystem;
//   - medium and large tests declare a tier tag (`//go:build medium` / `//go:build large`);
//   - every test under a tiered root (e.g. the terratest module) must declare a tier tag.
//
// It parses files syntactically (no type checking) so it works on any module without building it.
// Calls are resolved through each file's imports, including aliases and dot imports.
func testSize(req Request) ([]Finding, error) {
	if len(req.TierTags) == 0 {
		return nil, errors.New("request has no tierTags")
	}
	tierTags := toSet(req.TierTags)
	forbiddenCalls := toSet(req.ForbiddenCalls)
	forbiddenMethods := toSet(req.ForbiddenMethods)

	var findings []Finding
	for _, rel := range req.Files {
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, filepath.Join(req.Dir, filepath.FromSlash(rel)), nil, parser.ParseComments|parser.SkipObjectResolution)
		if err != nil {
			return nil, fmt.Errorf("parsing %s: %w", rel, err)
		}
		if !isSmall(file, tierTags) {
			continue
		}
		if root := matchingRoot(rel, req.TieredRoots); root != "" {
			pos := fset.Position(file.Package)
			findings = append(findings, Finding{
				Rule: req.Rule, File: rel, Line: pos.Line, Col: pos.Column, Symbol: "<file>", Detail: "missing-tier",
				Message: fmt.Sprintf("tests under %s must declare a tier build tag (//go:build %s)", root, strings.Join(req.TierTags, " or ")),
			})
			continue
		}
		findings = append(findings, smallTestFindings(req, fset, file, rel, forbiddenCalls, forbiddenMethods)...)
	}
	return findings, nil
}

// maxFreeTags caps the non-tier tags isSmall tries every setting of (2^n evaluations). A
// constraint with more is checked as a small test, the stricter choice.
const maxFreeTags = 10

// isSmall reports whether a file can be built with no tier tag set: its build constraint holds
// with every tier tag false for at least one setting of the other tags. Platform tags (GOOS,
// GOARCH, custom tags) do not change the tier, so `//go:build !windows` and
// `//go:build linux && !medium` are small, while `//go:build medium && !windows` is not.
func isSmall(file *ast.File, tierTags map[string]bool) bool {
	for _, group := range file.Comments {
		if group.Pos() >= file.Package {
			break
		}
		for _, c := range group.List {
			if !constraint.IsGoBuild(c.Text) {
				continue
			}
			expr, err := constraint.Parse(c.Text)
			if err != nil {
				continue // `go vet` reports malformed constraints.
			}
			return holdsWithoutTier(expr, tierTags)
		}
	}
	return true
}

// holdsWithoutTier tries every setting of the constraint's non-tier tags, with tier tags false.
func holdsWithoutTier(expr constraint.Expr, tierTags map[string]bool) bool {
	free := freeTags(expr, tierTags)
	if len(free) > maxFreeTags {
		return true
	}
	for mask := 0; mask < 1<<len(free); mask++ {
		set := map[string]bool{}
		for i, tag := range free {
			set[tag] = mask&(1<<i) != 0
		}
		if expr.Eval(func(tag string) bool { return set[tag] }) {
			return true
		}
	}
	return false
}

// freeTags lists the distinct non-tier tags in a constraint, in order of first use. It walks the
// whole expression, since Eval short-circuits and would skip tags.
func freeTags(expr constraint.Expr, tierTags map[string]bool) []string {
	var free []string
	seen := map[string]bool{}
	var walk func(constraint.Expr)
	walk = func(e constraint.Expr) {
		switch e := e.(type) {
		case *constraint.TagExpr:
			if !tierTags[e.Tag] && !seen[e.Tag] {
				seen[e.Tag] = true
				free = append(free, e.Tag)
			}
		case *constraint.NotExpr:
			walk(e.X)
		case *constraint.AndExpr:
			walk(e.X)
			walk(e.Y)
		case *constraint.OrExpr:
			walk(e.X)
			walk(e.Y)
		}
	}
	walk(expr)
	return free
}

func matchingRoot(rel string, roots []string) string {
	for _, root := range roots {
		prefix := strings.TrimSuffix(root, "/") + "/"
		if strings.HasPrefix(rel, prefix) {
			return root
		}
	}
	return ""
}

// importMatches matches an import path exactly, or by prefix when the entry ends in "/...".
func importMatches(importPath string, entries []string) bool {
	for _, entry := range entries {
		if prefix, ok := strings.CutSuffix(entry, "/..."); ok {
			if importPath == prefix || strings.HasPrefix(importPath, prefix+"/") {
				return true
			}
		} else if importPath == entry {
			return true
		}
	}
	return false
}

func smallTestFindings(req Request, fset *token.FileSet, file *ast.File, rel string, forbiddenCalls, forbiddenMethods map[string]bool) []Finding {
	var findings []Finding
	localNames := map[string]string{} // local identifier -> import path
	var dotImports []string           // `import . "os"`: their functions are called unqualified
	for _, spec := range file.Imports {
		importPath, err := strconv.Unquote(spec.Path.Value)
		if err != nil {
			continue // unreachable for files the parser accepted.
		}
		name := path.Base(importPath)
		if spec.Name != nil {
			name = spec.Name.Name
		}
		if name == "." {
			dotImports = append(dotImports, importPath)
		} else {
			localNames[name] = importPath
		}
		if importMatches(importPath, req.ForbiddenImports) {
			pos := fset.Position(spec.Pos())
			findings = append(findings, Finding{
				Rule: req.Rule, File: rel, Line: pos.Line, Col: pos.Column, Symbol: "<imports>", Detail: "import:" + importPath,
				Message: fmt.Sprintf("small test imports %s; move it to a medium or large test (//go:build medium)", importPath),
			})
		}
	}

	ordinals := map[string]int{} // symbol+label -> occurrences, keeps repeated calls distinct
	symbols := symbolNamer{}
	for _, decl := range file.Decls {
		symbol := "<package>"
		if fd, ok := decl.(*ast.FuncDecl); ok {
			symbol = symbols.name(funcSymbol(fd))
		}
		ast.Inspect(decl, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			label := forbiddenCallLabel(call, localNames, dotImports, forbiddenCalls, forbiddenMethods)
			if label == "" {
				return true
			}
			pos := fset.Position(call.Pos())
			key := symbol + "\x00" + label
			ordinals[key]++
			findings = append(findings, Finding{
				Rule: req.Rule, File: rel, Line: pos.Line, Col: pos.Column, Symbol: symbol, Detail: fmt.Sprintf("call:%s#%d", label, ordinals[key]),
				Message: fmt.Sprintf("small test calls %s, which touches the filesystem or environment; use an in-memory fake or move it to a medium test (//go:build medium)", label),
			})
			return true
		})
	}
	return findings
}

// forbiddenCallLabel names the forbidden function or method a call reaches, or returns "".
// Unqualified calls are matched against dot-imported packages; without type information a local
// function with the same name as a forbidden dot-imported one is reported too.
func forbiddenCallLabel(call *ast.CallExpr, localNames map[string]string, dotImports []string, forbiddenCalls, forbiddenMethods map[string]bool) string {
	switch fun := call.Fun.(type) {
	case *ast.Ident:
		for _, importPath := range dotImports {
			if qualified := importPath + "." + fun.Name; forbiddenCalls[qualified] {
				return qualified
			}
		}
	case *ast.SelectorExpr:
		if ident, ok := fun.X.(*ast.Ident); ok && localNames[ident.Name] != "" {
			if qualified := localNames[ident.Name] + "." + fun.Sel.Name; forbiddenCalls[qualified] {
				return qualified
			}
		} else if forbiddenMethods[fun.Sel.Name] {
			return "." + fun.Sel.Name
		}
	}
	return ""
}
