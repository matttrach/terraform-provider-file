package main

import (
	"fmt"
	"go/ast"
	"path/filepath"
)

// funcSymbol returns a stable, human-readable name for a function declaration:
// "Name" for functions and "Type.Name" for methods (pointer and type parameters stripped).
func funcSymbol(fd *ast.FuncDecl) string {
	if fd.Recv == nil || len(fd.Recv.List) == 0 {
		return fd.Name.Name
	}
	return recvTypeName(fd.Recv.List[0].Type) + "." + fd.Name.Name
}

func recvTypeName(expr ast.Expr) string {
	switch t := expr.(type) {
	case *ast.StarExpr:
		return recvTypeName(t.X)
	case *ast.IndexExpr:
		return recvTypeName(t.X)
	case *ast.IndexListExpr:
		return recvTypeName(t.X)
	case *ast.Ident:
		return t.Name
	default:
		return "?"
	}
}

// symbolNamer disambiguates repeated symbols within one file (e.g. several init functions).
type symbolNamer map[string]int

func (n symbolNamer) name(base string) string {
	n[base]++
	if n[base] == 1 {
		return base
	}
	return fmt.Sprintf("%s#%d", base, n[base])
}

// scopeSet maps absolute file paths of in-scope files to their request-relative names.
type scopeSet map[string]string

func newScopeSet(dir string, files []string) scopeSet {
	s := make(scopeSet, len(files))
	for _, f := range files {
		s[filepath.Join(dir, filepath.FromSlash(f))] = f
	}
	return s
}
