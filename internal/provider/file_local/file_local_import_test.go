// SPDX-License-Identifier: MPL-2.0

package file_local

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
	c "github.com/rancher/terraform-provider-file/internal/provider/file_client"
)

// failingReadClient is a file client whose Read fails with a fixed error.
type failingReadClient struct {
	c.MemoryFileClient
	err error
}

func (f *failingReadClient) Read(_ string, _ string) (string, string, error) {
	return "", "", f.err
}

func TestLocalResourceImportState(t *testing.T) {
	notFound := "the import id is the path to the file in the format <directory>/<name>"
	testCases := []struct {
		name    string
		client  c.FileClient
		setup   bool
		id      string
		want    map[string]string
		wantErr string
	}{
		{
			name:   "imports the file at the path",
			client: &c.MemoryFileClient{},
			setup:  true,
			id:     "some/dir/import.txt",
			want: map[string]string{
				// the id of the contents with the hard coded key used for unprotected files, see TestLocalResourceRead
				"id":              "60cef95046105ff4522c0c1f1aeeeba43d0d729dbcabdd8846c317c98cac60a2",
				"name":            "import.txt",
				"directory":       "some/dir",
				"permissions":     "0640",
				"contents":        "this is an unprotected read test",
				"protected":       "false",
				"hmac_secret_key": "",
			},
		},
		{
			name:    "missing file",
			client:  &c.MemoryFileClient{},
			id:      "some/dir/missing.txt",
			wantErr: `no file found at "some/dir/missing.txt", ` + notFound,
		},
		{
			name:    "empty id",
			client:  &c.MemoryFileClient{},
			id:      "",
			wantErr: `invalid import id "", ` + notFound,
		},
		{
			name:    "directory id",
			client:  &c.MemoryFileClient{},
			id:      "some/dir/",
			wantErr: `invalid import id "some/dir/", ` + notFound,
		},
		{
			name:    "read error",
			client:  &failingReadClient{err: errors.New("permission denied")},
			id:      "some/dir/import.txt",
			wantErr: "permission denied",
		},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			r := LocalResource{client: tc.client}
			if tc.setup {
				if err := tc.client.Create("some/dir", "import.txt", "this is an unprotected read test", "0640"); err != nil {
					t.Fatalf("Error setting up: %v", err)
				}
			}
			resp := resource.ImportStateResponse{
				State: tfsdk.State{
					Raw:    tftypes.NewValue(getObjectAttributeTypes(), nil),
					Schema: getLocalResourceSchema().Schema,
				},
			}
			r.ImportState(context.Background(), resource.ImportStateRequest{ID: tc.id}, &resp)
			if tc.wantErr != "" {
				if !resp.Diagnostics.HasError() {
					t.Fatalf("ImportState(%q) succeeded, want error containing %q", tc.id, tc.wantErr)
				}
				if got := resp.Diagnostics.Errors()[0].Detail(); !strings.Contains(got, tc.wantErr) {
					t.Errorf("ImportState(%q) error is %q, want it to contain %q", tc.id, got, tc.wantErr)
				}
				return
			}
			if resp.Diagnostics.HasError() {
				t.Fatalf("ImportState(%q) failed: %v", tc.id, resp.Diagnostics)
			}
			want := getReadResponse(t, tc.want).State
			if diff := cmp.Diff(want, resp.State); diff != "" {
				t.Errorf("ImportState(%q) state mismatch (-want +got):\n%s", tc.id, diff)
			}
		})
	}
}
