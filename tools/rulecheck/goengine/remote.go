package main

import (
	"errors"
	"fmt"
	"go/ast"
	"go/types"
	"path/filepath"
	"strings"

	"golang.org/x/tools/go/ast/inspector"
	"golang.org/x/tools/go/packages"
	"golang.org/x/tools/go/types/typeutil"
)

const loadMode = packages.NeedName | packages.NeedFiles | packages.NeedSyntax | packages.NeedTypes | packages.NeedTypesInfo

// remoteCallRetry reports every call to a configured remote-call sink that is not lexically
// inside a function literal passed directly as an argument to an approved retry helper, and every
// sink used as a function value anywhere (`get := http.Get`, `run(c.Do)`), because a call through
// the value can happen anywhere: even inside the helper's callback, the value can be stored
// outside it (`saved = http.Get`) and called later without a retry.
func remoteCallRetry(req Request) ([]Finding, error) {
	if len(req.Sinks) == 0 {
		return nil, errors.New("request has no sinks")
	}
	if len(req.ApprovedHelpers) == 0 {
		return nil, errors.New("request has no approvedHelpers")
	}
	sinks := toSet(req.Sinks)
	approved := toSet(req.ApprovedHelpers)
	scope := newScopeSet(req.Dir, req.Files)

	pkgs, err := packages.Load(&packages.Config{Mode: loadMode, Dir: req.Dir}, "./...")
	if err != nil {
		return nil, fmt.Errorf("loading packages: %w", err)
	}
	if msgs := packageErrors(pkgs); len(msgs) > 0 {
		return nil, fmt.Errorf("packages failed to load:\n%s", strings.Join(msgs, "\n"))
	}

	var findings []Finding
	for _, pkg := range pkgs {
		for _, file := range pkg.Syntax {
			rel, ok := scope[filepath.Clean(pkg.Fset.Position(file.Pos()).Filename)]
			if !ok {
				continue
			}
			findings = append(findings, checkFileRetry(req.Rule, rel, pkg, file, sinks, approved)...)
		}
	}
	return findings, nil
}

func checkFileRetry(rule, rel string, pkg *packages.Package, file *ast.File, sinks, approved map[string]bool) []Finding {
	var findings []Finding
	ordinals := map[string]int{}
	helpers := strings.Join(sortedKeys(approved), ", ")
	insp := inspector.New([]*ast.File{file})
	nodes := []ast.Node{(*ast.CallExpr)(nil), (*ast.SelectorExpr)(nil), (*ast.Ident)(nil)}
	insp.WithStack(nodes, func(n ast.Node, push bool, stack []ast.Node) bool {
		if !push {
			return true
		}
		call, isCall := n.(*ast.CallExpr)
		var name string
		if isCall {
			name = calleeName(pkg.TypesInfo, call)
		} else {
			name = referenceName(pkg.TypesInfo, stack)
		}
		if !sinks[name] || (isCall && insideApproved(pkg.TypesInfo, stack, approved)) {
			return true
		}
		label := name
		message := fmt.Sprintf("remote call %s is not wrapped in an approved retry helper (%s)", name, helpers)
		if !isCall {
			label = "reference " + name
			message = fmt.Sprintf("remote function %s is used as a value; call it directly inside an approved retry helper (%s)", name, helpers)
		}
		symbol := enclosingSymbol(stack)
		key := symbol + "|" + label
		ordinals[key]++
		pos := pkg.Fset.Position(n.Pos())
		findings = append(findings, Finding{
			Rule:    rule,
			File:    rel,
			Line:    pos.Line,
			Col:     pos.Column,
			Symbol:  symbol,
			Detail:  fmt.Sprintf("%s#%d", label, ordinals[key]),
			Message: message,
		})
		return true
	})
	return findings
}

// calleeName returns the fully qualified name of the function a call invokes, or "".
func calleeName(info *types.Info, call *ast.CallExpr) string {
	fn, ok := typeutil.Callee(info, call).(*types.Func)
	if !ok {
		return ""
	}
	return fn.FullName()
}

// referenceName returns the fully qualified name of the function that the identifier or selector
// at the top of the stack refers to when it is used as a value rather than called, or "".
// Package functions (`http.Get`), method values (`c.Do`) and method expressions
// (`(*http.Client).Do`) are all references; the selector of a qualified name is checked once,
// as the selector expression.
func referenceName(info *types.Info, stack []ast.Node) string {
	var id *ast.Ident
	switch n := stack[len(stack)-1].(type) {
	case *ast.SelectorExpr:
		id = n.Sel
	case *ast.Ident:
		if sel, ok := stack[len(stack)-2].(*ast.SelectorExpr); ok && sel.Sel == n {
			return ""
		}
		id = n
	}
	fn, ok := info.Uses[id].(*types.Func)
	if !ok || isCallee(stack) {
		return ""
	}
	return fn.FullName()
}

// isCallee reports whether the expression at the top of the stack, inside any parentheses,
// is the function of a call expression.
func isCallee(stack []ast.Node) bool {
	child := stack[len(stack)-1]
	for i := len(stack) - 2; i >= 0; i-- {
		switch parent := stack[i].(type) {
		case *ast.ParenExpr:
			child = parent
		case *ast.CallExpr:
			return parent.Fun == child
		default:
			return false
		}
	}
	return false
}

// insideApproved reports whether the innermost-to-outermost stack contains a function
// literal that is passed directly as an argument to an approved helper.
func insideApproved(info *types.Info, stack []ast.Node, approved map[string]bool) bool {
	for i := len(stack) - 1; i > 0; i-- {
		lit, ok := stack[i].(*ast.FuncLit)
		if !ok {
			continue
		}
		parent, ok := stack[i-1].(*ast.CallExpr)
		if !ok || !approved[calleeName(info, parent)] {
			continue
		}
		for _, arg := range parent.Args {
			if arg == lit {
				return true
			}
		}
	}
	return false
}

func enclosingSymbol(stack []ast.Node) string {
	for _, n := range stack {
		if fd, ok := n.(*ast.FuncDecl); ok {
			return funcSymbol(fd)
		}
	}
	return "<package>"
}

func packageErrors(pkgs []*packages.Package) []string {
	var msgs []string
	packages.Visit(pkgs, nil, func(p *packages.Package) {
		for _, e := range p.Errors {
			msgs = append(msgs, e.Error())
		}
	})
	return msgs
}

func toSet(items []string) map[string]bool {
	s := make(map[string]bool, len(items))
	for _, it := range items {
		s[it] = true
	}
	return s
}
