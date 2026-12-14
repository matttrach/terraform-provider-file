package steps

import (
	"fmt"
	"path"
	"regexp"
	"strconv"
	"strings"

	"github.com/rancher/terraform-provider-file/test/lifecycle"
)

// The world is one scenario's configuration, described in the terms the
// feature files use (files, snapshots, directories, a server) and rendered to
// HCL before every terraform command. Paths are relative to the workspace's
// files directory and use forward slashes.

// file is a file_local resource.
type file struct {
	path     string
	contents string
	mode     string
	// protected files carry an id computed from their contents with signKey.
	protected bool
	signKey   string
	// keyInConfig puts signKey in the hmac_secret_key argument.
	keyInConfig bool
	// staleID, when set, is used as the id instead of the HMAC of contents.
	staleID string
	// readBack adds a file_local data source and an output for the file.
	readBack bool
	// importIt adds an import block that adopts the file at its path.
	importIt bool
	// inDir is the directory resource the file depends on.
	inDir string
	// fromServer takes the contents from the server's address and user.
	fromServer bool
	// restoreFrom takes the contents from the named snapshot.
	restoreFrom string
	// listingOf takes the contents from the listing of the named directory.
	listingOf string
}

// snapshot is a file_local_snapshot resource, read back through the
// file_local_snapshot data source.
type snapshot struct {
	name     string
	path     string
	trigger  string
	compress bool
}

// directory is a file_local_directory resource, optionally listed through the
// file_local_directory data source.
type directory struct {
	path   string
	listed bool
}

// server stands in for other infrastructure whose details are only known
// after apply: a terraform_data resource.
type server struct {
	ip   string
	user string
}

type world struct {
	// dir is the absolute workspace directory that paths are relative to.
	dir         string
	files       []*file
	snapshots   []*snapshot
	directories []*directory
	server      *server
}

var nonIdentifier = regexp.MustCompile(`[^A-Za-z0-9_]`)

// label turns a path or name into a terraform identifier.
func label(prefix, name string) string {
	return prefix + "_" + nonIdentifier.ReplaceAllString(name, "_")
}

func (f *file) label() string      { return label("f", f.path) }
func (s *snapshot) label() string  { return label("s", s.name) }
func (d *directory) label() string { return label("d", d.path) }

// hclString quotes s as an HCL string literal, escaping template sequences.
func hclString(s string) string {
	q := strconv.Quote(s)
	q = strings.ReplaceAll(q, "${", "$${")
	return strings.ReplaceAll(q, "%{", "%%{")
}

// hclPath is the HCL expression for a path under the workspace directory.
func hclPath(rel string) string {
	if rel == "." || rel == "" {
		return "local.dir"
	}
	return fmt.Sprintf("\"${local.dir}/%s\"", rel)
}

func (w *world) file(p string) *file {
	for _, f := range w.files {
		if f.path == p {
			return f
		}
	}
	return nil
}

func (w *world) snapshot(name string) *snapshot {
	for _, s := range w.snapshots {
		if s.name == name {
			return s
		}
	}
	return nil
}

func (w *world) directory(p string) *directory {
	for _, d := range w.directories {
		if d.path == p {
			return d
		}
	}
	return nil
}

func (f *file) id() string {
	if f.staleID != "" {
		return f.staleID
	}
	return lifecycle.HMAC(f.contents, f.signKey)
}

// hcl renders the whole configuration.
func (w *world) hcl() string {
	var b strings.Builder
	if w.server != nil {
		fmt.Fprintf(&b, "resource \"terraform_data\" \"server\" {\n  input = {\n    ip   = %s\n    user = %s\n  }\n}\n\n", hclString(w.server.ip), hclString(w.server.user))
	}
	for _, d := range w.directories {
		w.renderDirectory(&b, d)
	}
	for _, f := range w.files {
		w.renderFile(&b, f)
	}
	for _, s := range w.snapshots {
		w.renderSnapshot(&b, s)
	}
	return b.String()
}

func (w *world) renderDirectory(b *strings.Builder, d *directory) {
	fmt.Fprintf(b, "resource \"file_local_directory\" %q {\n  path = %s\n}\n\n", d.label(), hclPath(d.path))
	if !d.listed {
		return
	}
	deps := []string{"file_local_directory." + d.label()}
	for _, f := range w.files {
		if f.inDir == d.path {
			deps = append(deps, "file_local."+f.label())
		}
	}
	fmt.Fprintf(b, "data \"file_local_directory\" %q {\n  path       = file_local_directory.%s.path\n  depends_on = [%s]\n}\n\n", d.label(), d.label(), strings.Join(deps, ", "))
	fmt.Fprintf(b, "output \"listing_%s\" {\n  value     = jsonencode(sort([for f in data.file_local_directory.%s.files : f.name]))\n  sensitive = true\n}\n\n", d.label(), d.label())
}

func (w *world) renderFile(b *strings.Builder, f *file) {
	contents := hclString(f.contents)
	switch {
	case f.fromServer:
		contents = "jsonencode(terraform_data.server.output)"
	case f.restoreFrom != "":
		contents = fmt.Sprintf("data.file_local_snapshot.%s.data", w.snapshot(f.restoreFrom).label())
	case f.listingOf != "":
		contents = fmt.Sprintf("jsonencode(sort([for f in data.file_local_directory.%s.files : f.name]))", w.directory(f.listingOf).label())
	}
	fmt.Fprintf(b, "resource \"file_local\" %q {\n  directory = %s\n  name      = %s\n  contents  = %s\n", f.label(), hclPath(path.Dir(f.path)), hclString(path.Base(f.path)), contents)
	if f.mode != "" {
		fmt.Fprintf(b, "  permissions = %s\n", hclString(f.mode))
	}
	if f.protected {
		fmt.Fprintf(b, "  protected = true\n  id        = %s\n", hclString(f.id()))
		if f.keyInConfig {
			fmt.Fprintf(b, "  hmac_secret_key = %s\n", hclString(f.signKey))
		}
	}
	if f.inDir != "" {
		fmt.Fprintf(b, "  depends_on = [file_local_directory.%s]\n", w.directory(f.inDir).label())
	}
	b.WriteString("}\n\n")
	if f.readBack {
		fmt.Fprintf(b, "data \"file_local\" %q {\n  directory  = file_local.%s.directory\n  name       = file_local.%s.name\n  depends_on = [file_local.%s]\n}\n\n", f.label(), f.label(), f.label(), f.label())
		fmt.Fprintf(b, "output \"read_%s\" {\n  value     = data.file_local.%s.contents\n  sensitive = true\n}\n\n", f.label(), f.label())
	}
	if f.importIt {
		// A literal id: terraform 1.5, the oldest version supported, doesn't
		// accept expressions in import blocks.
		fmt.Fprintf(b, "import {\n  to = file_local.%s\n  id = %s\n}\n\n", f.label(), hclString(w.dir+"/"+f.path))
	}
}

func (w *world) renderSnapshot(b *strings.Builder, s *snapshot) {
	fmt.Fprintf(b, "resource \"file_local_snapshot\" %q {\n  directory      = %s\n  name           = %s\n  update_trigger = %s\n", s.label(), hclPath(path.Dir(s.path)), hclString(path.Base(s.path)), hclString(s.trigger))
	if s.compress {
		b.WriteString("  compress       = true\n")
	}
	// A snapshot of a managed file waits for it, unless the file is restored
	// from this snapshot, which would be a cycle.
	if f := w.file(s.path); f != nil && f.restoreFrom != s.name {
		fmt.Fprintf(b, "  depends_on     = [file_local.%s]\n", f.label())
	}
	b.WriteString("}\n\n")
	fmt.Fprintf(b, "data \"file_local_snapshot\" %q {\n  contents   = file_local_snapshot.%s.snapshot\n  decompress = %t\n}\n\n", s.label(), s.label(), s.compress)
	fmt.Fprintf(b, "output \"snapshot_%s\" {\n  value     = data.file_local_snapshot.%s.data\n  sensitive = true\n}\n\n", s.label(), s.label())
	fmt.Fprintf(b, "output \"snapshot_size_%s\" {\n  value     = length(file_local_snapshot.%s.snapshot)\n  sensitive = true\n}\n\n", s.label(), s.label())
}
