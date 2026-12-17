package file_local_snapshot

import (
	"context"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

func TestLocalSnapshotResourceImportState(t *testing.T) {
	format := "the import id is the path to the file in the format <directory>/<name>"
	testCases := []struct {
		name    string
		fail    string
		id      string
		wantErr string
	}{
		{name: "imports a snapshot of the file at the path", id: "some/dir/" + testName},
		{name: "empty id", id: "", wantErr: `invalid import id "", ` + format},
		{name: "directory id", id: "some/dir/", wantErr: `invalid import id "some/dir/", ` + format},
		{
			name:    "snapshot failure",
			fail:    "Copy",
			id:      "some/dir/missing.txt",
			wantErr: `can't snapshot "some/dir/missing.txt", ` + format + ": copying file to temporary directory: injected failure",
		},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			r := LocalSnapshotResource{client: newSnapshotClient(t, tc.fail)}
			resp := resource.ImportStateResponse{
				State: tfsdk.State{
					Raw:    tftypes.NewValue(getLocalSnapshotResourceAttributeTypes(), nil),
					Schema: getLocalSnapshotResourceSchema().Schema,
				},
			}
			r.ImportState(context.Background(), resource.ImportStateRequest{ID: tc.id}, &resp)
			if tc.wantErr != "" {
				if !resp.Diagnostics.HasError() {
					t.Fatalf("ImportState(%q) succeeded, want error %q", tc.id, tc.wantErr)
				}
				if got := resp.Diagnostics.Errors()[0].Detail(); got != tc.wantErr {
					t.Errorf("ImportState(%q) error is %q, want %q", tc.id, got, tc.wantErr)
				}
				return
			}
			if resp.Diagnostics.HasError() {
				t.Fatalf("ImportState(%q) failed: %v", tc.id, resp.Diagnostics)
			}
			var got LocalSnapshotResourceModel
			if diags := resp.State.Get(context.Background(), &got); diags.HasError() {
				t.Fatalf("reading the imported state: %v", diags)
			}
			if diff := cmp.Diff(map[string]string{
				"id":             testID,
				"name":           testName,
				"directory":      "some/dir",
				"snapshot":       testEncoded,
				"compress":       "false",
				"update_trigger": "<null>",
			}, map[string]string{
				"id":             got.ID.ValueString(),
				"name":           got.Name.ValueString(),
				"directory":      got.Directory.ValueString(),
				"snapshot":       got.LocalSnapshot.ValueString(),
				"compress":       got.Compress.String(),
				"update_trigger": got.UpdateTrigger.String(),
			}); diff != "" {
				t.Errorf("ImportState(%q) state mismatch (-want +got):\n%s", tc.id, diff)
			}
		})
	}
}
