//go:build medium

package snapshot

import (
	"fmt"
	"testing"

	"github.com/rancher/terraform-provider-file/test/lifecycle"
)

const importDefect = "file_local_snapshot ImportState passes only the id through and Read is a no-op, so the imported resource has no directory and the next plan replaces it; import ID format pending maintainer decision"

// settings are the knobs the lifecycle steps turn.
type settings struct {
	source, plainTrigger, compressedTrigger, plainName string
	plainCompress                                      bool
}

// config manages two source files, an uncompressed and a compressed
// snapshot, and decodes both snapshots through the file_local_snapshot data
// source.
func config(s settings) string {
	return fmt.Sprintf(`resource "file_local" "source" {
  directory = local.dir
  name      = "source.txt"
  contents  = %[1]q
}

resource "file_local" "other" {
  directory = local.dir
  name      = "other.txt"
  contents  = "other"
}

resource "file_local_snapshot" "plain" {
  directory      = local.dir
  name           = %[3]q
  update_trigger = %[2]q
  compress       = %[4]t
  depends_on     = [file_local.source, file_local.other]
}

resource "file_local_snapshot" "compressed" {
  directory      = local.dir
  name           = "source.txt"
  update_trigger = %[5]q
  compress       = true
  depends_on     = [file_local.source]
}

data "file_local_snapshot" "plain" {
  contents   = file_local_snapshot.plain.snapshot
  decompress = file_local_snapshot.plain.compress
}

data "file_local_snapshot" "compressed" {
  contents   = file_local_snapshot.compressed.snapshot
  decompress = true
}

output "plain" {
  value     = data.file_local_snapshot.plain.data
  sensitive = true
}

output "compressed" {
  value     = data.file_local_snapshot.compressed.data
  sensitive = true
}
`, s.source, s.plainTrigger, s.plainName, s.plainCompress, s.compressedTrigger)
}

func requireSnapshots(t *testing.T, w *lifecycle.Workspace, plain, compressed string) {
	t.Helper()
	if got := w.Output("plain"); got != plain {
		t.Errorf("plain snapshot = %q, want %q", got, plain)
	}
	if got := w.Output("compressed"); got != compressed {
		t.Errorf("compressed snapshot = %q, want %q", got, compressed)
	}
	// Snapshots stage their work in temporary files that must not leak into the directory.
	w.RequireAbsent("encoded_source.txt", "compressed_source.txt", "encoded_other.txt", "compressed_other.txt")
}

// TestLifecycleSnapshot walks file_local_snapshot through the user
// lifecycle: targeted and full apply, idempotence, snapshot retention while
// the source changes, trigger-driven refresh, forced replacement, replacing
// configuration changes, source drift, targeted destroy, import and full
// destroy.
func TestLifecycleSnapshot(t *testing.T) {
	t.Parallel()
	ws := lifecycle.New(t)

	s := settings{source: "version one", plainTrigger: "t1", compressedTrigger: "t1", plainName: "source.txt"}
	all := []string{
		"file_local.source", "file_local.other", "file_local_snapshot.plain", "file_local_snapshot.compressed",
		"data.file_local_snapshot.plain", "data.file_local_snapshot.compressed",
	}

	ws.Steps(
		lifecycle.Step{Name: "targeted apply creates the target and its dependencies", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Config(config(s))
			w.Apply("-target=file_local_snapshot.plain")
			w.RequireState("file_local.source", "file_local.other", "file_local_snapshot.plain")
		}},
		lifecycle.Step{Name: "full apply creates the rest", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Apply()
			w.RequireState(all...)
			requireSnapshots(t, w, "version one", "version one")
		}},
		lifecycle.Step{Name: "re-plan is empty", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "source change keeps the snapshot", Run: func(t *testing.T, w *lifecycle.Workspace) {
			s.source = "version two"
			w.Config(config(s))
			plan := w.Plan()
			lifecycle.RequireAction(t, plan, "file_local.source", lifecycle.ActionUpdate)
			lifecycle.RequireAction(t, plan, "file_local_snapshot.plain", lifecycle.ActionNoOp)
			lifecycle.RequireAction(t, plan, "file_local_snapshot.compressed", lifecycle.ActionNoOp)
			w.Apply()
			w.RequireFile("source.txt", "version two", 0o600)
			requireSnapshots(t, w, "version one", "version one")
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "trigger change refreshes the snapshot in place", Run: func(t *testing.T, w *lifecycle.Workspace) {
			s.plainTrigger = "t2"
			w.Config(config(s))
			plan := w.Plan()
			lifecycle.RequireAction(t, plan, "file_local_snapshot.plain", lifecycle.ActionUpdate)
			lifecycle.RequireAction(t, plan, "file_local_snapshot.compressed", lifecycle.ActionNoOp)
			w.Apply()
			requireSnapshots(t, w, "version two", "version one")
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "trigger change refreshes a compressed snapshot in place", Run: func(t *testing.T, w *lifecycle.Workspace) {
			s.compressedTrigger = "t2"
			w.Config(config(s))
			plan := w.Plan()
			lifecycle.RequireAction(t, plan, "file_local_snapshot.plain", lifecycle.ActionNoOp)
			lifecycle.RequireAction(t, plan, "file_local_snapshot.compressed", lifecycle.ActionUpdate)
			w.Apply()
			requireSnapshots(t, w, "version two", "version two")
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "replace takes a fresh snapshot", Run: func(t *testing.T, w *lifecycle.Workspace) {
			s.source = "version three"
			w.Config(config(s))
			w.Apply("-target=file_local.source")
			lifecycle.RequireAction(t, w.Plan("-replace=file_local_snapshot.plain"), "file_local_snapshot.plain", lifecycle.ActionReplace)
			w.Apply("-replace=file_local_snapshot.plain")
			requireSnapshots(t, w, "version three", "version two")
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "compress change replaces the snapshot", Run: func(t *testing.T, w *lifecycle.Workspace) {
			s.plainCompress = true
			w.Config(config(s))
			lifecycle.RequireAction(t, w.Plan(), "file_local_snapshot.plain", lifecycle.ActionReplace)
			w.Apply()
			requireSnapshots(t, w, "version three", "version two")
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "name change replaces the snapshot", Run: func(t *testing.T, w *lifecycle.Workspace) {
			s.plainName = "other.txt"
			w.Config(config(s))
			lifecycle.RequireAction(t, w.Plan(), "file_local_snapshot.plain", lifecycle.ActionReplace)
			w.Apply()
			requireSnapshots(t, w, "other", "version two")
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "deleting the source keeps the snapshot", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Remove("source.txt")
			plan := w.Plan()
			lifecycle.RequireAction(t, plan, "file_local.source", lifecycle.ActionCreate)
			lifecycle.RequireAction(t, plan, "file_local_snapshot.compressed", lifecycle.ActionNoOp)
			w.Apply()
			w.RequireFile("source.txt", "version three", 0o600)
			requireSnapshots(t, w, "other", "version two")
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "targeted destroy removes only the target", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Destroy("-target=file_local_snapshot.compressed")
			// Terraform keeps a dependent data source's last result in state after a targeted destroy.
			w.RequireState("file_local.source", "file_local.other", "file_local_snapshot.plain", "data.file_local_snapshot.plain", "data.file_local_snapshot.compressed")
			w.RequireFile("source.txt", "version three", 0o600)
		}},
		// The CLI import command cannot be used here: it evaluates the data
		// source that reads the not-yet-imported snapshot and fails before
		// reaching the provider. An import block defers that read.
		lifecycle.Step{Name: "import block adopts an existing snapshot", KnownDefect: importDefect, Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Config(config(s) + `
import {
  to = file_local_snapshot.compressed
  id = "imported"
}
`)
			lifecycle.RequireAction(t, w.Plan(), "file_local_snapshot.compressed", lifecycle.ActionNoOp)
			w.Apply()
			requireSnapshots(t, w, "other", "version three")
			w.RequireNoChanges()
		}},
		lifecycle.Step{Name: "full destroy removes everything", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Config(config(s))
			w.Destroy()
			w.RequireState()
			w.RequireAbsent("source.txt", "other.txt")
		}},
	)
}

const concurrentDefect = "file_local_snapshot Update stages compressed_<name> and encoded_<name> in the source directory instead of a private temporary directory, so two snapshots of one file refreshed in the same apply collide; fix pending maintainer decision"

// TestLifecycleSnapshotConcurrentRefresh refreshes two snapshots of the same
// file in one apply, which terraform runs in parallel.
func TestLifecycleSnapshotConcurrentRefresh(t *testing.T) {
	t.Parallel()
	ws := lifecycle.New(t)
	s := settings{source: "version one", plainTrigger: "t1", compressedTrigger: "t1", plainName: "source.txt"}

	ws.Steps(
		lifecycle.Step{Name: "apply", Run: func(t *testing.T, w *lifecycle.Workspace) {
			w.Config(config(s))
			w.Apply()
			requireSnapshots(t, w, "version one", "version one")
		}},
		// The collision is a race, so several rounds make it reproduce reliably.
		lifecycle.Step{Name: "refreshing both snapshots at once", KnownDefect: concurrentDefect, Run: func(t *testing.T, w *lifecycle.Workspace) {
			s := s
			for round := 2; round <= 6; round++ {
				s.source = fmt.Sprintf("version %d", round)
				s.plainTrigger = fmt.Sprintf("t%d", round)
				s.compressedTrigger = s.plainTrigger
				w.Config(config(s))
				w.Apply()
				requireSnapshots(t, w, s.source, s.source)
				w.RequireNoChanges()
			}
		}},
	)
}
