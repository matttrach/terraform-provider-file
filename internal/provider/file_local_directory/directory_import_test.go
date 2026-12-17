// SPDX-License-Identifier: MPL-2.0

package file_local_directory

import (
	"context"
	"errors"
	"io/fs"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
	c "github.com/rancher/terraform-provider-file/internal/provider/directory_client"
)

// failingReadClient is a directory client whose Read fails with a fixed error.
type failingReadClient struct {
	c.MemoryDirectoryClient
	err error
}

func (f *failingReadClient) Read(_ string) (string, map[string]map[string]string, error) {
	return "", nil, f.err
}

func TestLocalDirectoryResourceImportState(t *testing.T) {
	testCases := []struct {
		name    string
		client  c.DirectoryClient
		setup   bool
		id      string
		want    map[string]string
		wantErr string
	}{
		{
			name:   "imports the directory at the path",
			client: &c.MemoryDirectoryClient{},
			setup:  true,
			id:     testPath,
			want: map[string]string{
				"id":          testID,
				"path":        testPath,
				"permissions": "0750",
				// the imported directory is the one removed on destroy, not its parents
				"created": testPath,
			},
		},
		{
			name:    "missing directory",
			client:  &c.MemoryDirectoryClient{},
			id:      testPath,
			wantErr: `no directory found at "` + testPath + `", the import id is the path to the directory`,
		},
		{
			name:    "missing directory on the filesystem",
			client:  &failingReadClient{err: fs.ErrNotExist},
			id:      testPath,
			wantErr: `no directory found at "` + testPath + `"`,
		},
		{
			name:    "empty id",
			client:  &c.MemoryDirectoryClient{},
			id:      "",
			wantErr: `invalid import id "", the import id is the path to the directory`,
		},
		{
			name:    "read error",
			client:  &failingReadClient{err: errors.New("permission denied")},
			id:      testPath,
			wantErr: "permission denied",
		},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			r := LocalDirectoryResource{client: tc.client}
			if tc.setup {
				if _, err := tc.client.Create(testPath, "0750"); err != nil {
					t.Fatalf("Error setting up: %v", err)
				}
			}
			resp := resource.ImportStateResponse{
				State: tfsdk.State{
					Raw:    tftypes.NewValue(getObjectAttributeTypes(), nil),
					Schema: getLocalDirectoryResourceSchema().Schema,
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
