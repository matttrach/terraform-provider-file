package main

import (
	"bufio"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"golang.org/x/mod/modfile"
)

// block is one statement block from a Go coverage profile.
type block struct {
	startLine, startCol, endLine, endCol int
	numStmts                             int
	count                                int
}

// coverage maps zero-count blocks in a merged coverage profile onto the function declarations
// that contain them and reports one finding per function with unexecuted statements.
func coverage(req Request) ([]Finding, error) {
	if req.Profile == "" {
		return nil, errors.New("request has no profile")
	}
	modData, err := os.ReadFile(filepath.Join(req.Dir, "go.mod"))
	if err != nil {
		return nil, fmt.Errorf("reading go.mod: %w", err)
	}
	modPath := modfile.ModulePath(modData)
	if modPath == "" {
		return nil, errors.New("go.mod has no module path")
	}
	blocks, err := parseProfile(req.Profile, modPath)
	if err != nil {
		return nil, err
	}

	var findings []Finding
	for _, rel := range req.Files {
		if !strings.HasSuffix(rel, ".go") || strings.HasSuffix(rel, "_test.go") {
			continue
		}
		fileFindings, err := coverageForFile(req, rel, blocks[rel])
		if err != nil {
			return nil, err
		}
		findings = append(findings, fileFindings...)
	}
	return findings, nil
}

// parseProfile reads a coverage profile and merges duplicate blocks (written once per test
// binary when -coverpkg is used) by taking the maximum count. Keys are module-relative paths.
func parseProfile(path, modPath string) (map[string][]block, error) {
	f, err := os.Open(filepath.Clean(path))
	if err != nil {
		return nil, fmt.Errorf("opening profile: %w", err)
	}
	defer f.Close()

	type key struct {
		file string
		pos  [4]int
	}
	merged := map[key]*block{}
	var order []key
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 1024*1024), 16*1024*1024)
	lineNo := 0
	for sc.Scan() {
		lineNo++
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "mode:") {
			continue
		}
		file, b, err := parseProfileLine(line)
		if err != nil {
			return nil, fmt.Errorf("profile line %d: %w", lineNo, err)
		}
		rel, ok := strings.CutPrefix(file, modPath+"/")
		if !ok {
			continue
		}
		k := key{rel, [4]int{b.startLine, b.startCol, b.endLine, b.endCol}}
		if existing, ok := merged[k]; ok {
			existing.count = max(existing.count, b.count)
			continue
		}
		merged[k] = &b
		order = append(order, k)
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("reading profile: %w", err)
	}
	out := map[string][]block{}
	for _, k := range order {
		out[k.file] = append(out[k.file], *merged[k])
	}
	return out, nil
}

// parseProfileLine parses "path/file.go:startLine.startCol,endLine.endCol numStmts count".
func parseProfileLine(line string) (string, block, error) {
	var b block
	colon := strings.LastIndex(line, ":")
	if colon < 0 {
		return "", b, fmt.Errorf("malformed line %q", line)
	}
	fields := strings.Fields(line[colon+1:])
	if len(fields) != 3 {
		return "", b, fmt.Errorf("malformed line %q", line)
	}
	n, err := fmt.Sscanf(fields[0], "%d.%d,%d.%d", &b.startLine, &b.startCol, &b.endLine, &b.endCol)
	if err != nil || n != 4 {
		return "", b, fmt.Errorf("malformed range in %q", line)
	}
	if b.numStmts, err = strconv.Atoi(fields[1]); err != nil {
		return "", b, fmt.Errorf("malformed statement count in %q", line)
	}
	if b.count, err = strconv.Atoi(fields[2]); err != nil {
		return "", b, fmt.Errorf("malformed hit count in %q", line)
	}
	return line[:colon], b, nil
}

type funcSpan struct {
	symbol           string
	line, col        int
	startLine, start int
	endLine, end     int
	stmts            int
}

func (s funcSpan) contains(b block) bool {
	afterStart := b.startLine > s.startLine || (b.startLine == s.startLine && b.startCol >= s.start)
	beforeEnd := b.startLine < s.endLine || (b.startLine == s.endLine && b.startCol <= s.end)
	return afterStart && beforeEnd
}

func coverageForFile(req Request, rel string, blocks []block) ([]Finding, error) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, filepath.Join(req.Dir, filepath.FromSlash(rel)), nil, parser.SkipObjectResolution)
	if err != nil {
		return nil, fmt.Errorf("parsing %s: %w", rel, err)
	}
	spans := functionSpans(fset, file)

	// A file with function bodies but no profile entries was never compiled into any test binary.
	if len(blocks) == 0 {
		var findings []Finding
		for _, s := range spans {
			if s.stmts == 0 {
				continue
			}
			findings = append(findings, coverageFinding(req.Rule, rel, s,
				"no test binary instrumented this file; none of its statements were executed by any test"))
		}
		return findings, nil
	}

	type miss struct {
		stmts int
		lines []int
	}
	misses := map[string]*miss{}
	pkgSpan := funcSpan{symbol: "<package>", line: 1, col: 1}
	for _, b := range blocks {
		if b.count > 0 || b.numStmts == 0 {
			continue
		}
		owner := pkgSpan
		for _, s := range spans {
			if s.contains(b) {
				owner = s
				break
			}
		}
		m, ok := misses[owner.symbol]
		if !ok {
			m = &miss{}
			misses[owner.symbol] = m
		}
		m.stmts += b.numStmts
		m.lines = append(m.lines, b.startLine)
	}

	var findings []Finding
	for _, s := range append(spans, pkgSpan) {
		m, ok := misses[s.symbol]
		if !ok {
			continue
		}
		findings = append(findings, coverageFinding(req.Rule, rel, s,
			fmt.Sprintf("%d statement(s) never executed by any test (starting at line(s) %s)", m.stmts, joinLines(m.lines))))
	}
	return findings, nil
}

func functionSpans(fset *token.FileSet, file *ast.File) []funcSpan {
	var spans []funcSpan
	namer := symbolNamer{}
	for _, decl := range file.Decls {
		fd, ok := decl.(*ast.FuncDecl)
		if !ok || fd.Body == nil {
			continue
		}
		pos := fset.Position(fd.Pos())
		start := fset.Position(fd.Body.Lbrace)
		end := fset.Position(fd.Body.Rbrace)
		spans = append(spans, funcSpan{
			symbol:    namer.name(funcSymbol(fd)),
			line:      pos.Line,
			col:       pos.Column,
			startLine: start.Line,
			start:     start.Column,
			endLine:   end.Line,
			end:       end.Column,
			stmts:     len(fd.Body.List),
		})
	}
	return spans
}

func coverageFinding(rule, rel string, s funcSpan, message string) Finding {
	return Finding{Rule: rule, File: rel, Line: s.line, Col: s.col, Symbol: s.symbol, Detail: "", Message: message}
}

func joinLines(lines []int) string {
	sort.Ints(lines)
	parts := make([]string, 0, len(lines))
	for i, l := range lines {
		if i > 0 && lines[i-1] == l {
			continue
		}
		parts = append(parts, strconv.Itoa(l))
	}
	return strings.Join(parts, ", ")
}

func sortedKeys(m map[string]bool) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
