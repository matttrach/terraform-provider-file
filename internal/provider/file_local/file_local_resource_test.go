// SPDX-License-Identifier: MPL-2.0

package file_local

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
	c "github.com/rancher/terraform-provider-file/internal/provider/file_client"
)

const (
	defaultID            = ""
	defaultDirectory     = "."
	defaultPerm          = "0600"
	defaultProtected     = "false"
	defaultHmacSecretKey = ""
)

var booleanFields = []string{"protected", "fake"}

func TestLocalResourceMetadata(t *testing.T) {
	t.Run("Metadata function", func(t *testing.T) {
		testCases := []struct {
			name string
			fit  LocalResource
			want resource.MetadataResponse
		}{
			{"Basic test", LocalResource{}, resource.MetadataResponse{TypeName: "file_local"}},
		}
		for _, tc := range testCases {
			t.Run(tc.name, func(t *testing.T) {
				res := resource.MetadataResponse{}
				tc.fit.Metadata(context.Background(), resource.MetadataRequest{ProviderTypeName: "file"}, &res)
				got := res
				if got != tc.want {
					t.Errorf("%#v.Metadata() is %v; want %v", tc.fit, got, tc.want)
				}
			})
		}
	})
}

func TestLocalSchema(t *testing.T) {
	t.Run("Schema function", func(t *testing.T) {
		testCases := []struct {
			name string
			fit  LocalResource
			want resource.SchemaResponse
		}{
			{"Basic test", LocalResource{}, *getLocalResourceSchema()},
		}
		for _, tc := range testCases {
			t.Run(tc.name, func(t *testing.T) {
				r := resource.SchemaResponse{}
				tc.fit.Schema(context.Background(), resource.SchemaRequest{}, &r)
				got := r
				if diff := cmp.Diff(tc.want, got); diff != "" {
					t.Errorf("Schema() mismatch (-want +got):\n%s", diff)
				}
			})
		}
	})
}

func TestLocalResourceCreate(t *testing.T) {
	t.Run("Create function", func(t *testing.T) {
		testCases := []struct {
			name string
			fit  LocalResource
			have resource.CreateRequest
			want resource.CreateResponse
		}{
			{
				"Basic",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getCreateRequest(t, map[string]string{
					"id":              defaultID,
					"name":            "test_basic.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a basic test",
					"protected":       defaultProtected,
					"hmac_secret_key": defaultHmacSecretKey, // this should use the hard coded hmac secret key for unprotected files
				}),
				// want
				getCreateResponse(t, map[string]string{
					"id":              "3de642fb91d2fb0ce02fe66c3d19ebdf44cbc6a2ebcc2dad22f1950b67c1217f",
					"name":            "test_basic.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a basic test",
					"protected":       defaultProtected,
					"hmac_secret_key": defaultHmacSecretKey,
				}),
			},
			{
				"Protected",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getCreateRequest(t, map[string]string{
					"id":              "4ccd8ec7ea24e0524c8aba459fbf3a2649ec3cd96a1c8f9dfb326cc57a9d3127",
					"name":            "test_protected.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a test",
					"protected":       "true",
					"hmac_secret_key": "this-is-a-test-key",
				}),
				// want
				getCreateResponse(t, map[string]string{
					"id":              "4ccd8ec7ea24e0524c8aba459fbf3a2649ec3cd96a1c8f9dfb326cc57a9d3127",
					"name":            "test_protected.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a test",
					"protected":       "true",
					"hmac_secret_key": "this-is-a-test-key",
				}),
			},
			{
				"Protected using key from environment",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getCreateRequest(t, map[string]string{
					"id":              "156113a2ce197ae6899691f2eca8629e0d6707ccafeab8e488b68e0a5a68ec31",
					"name":            "test_protected.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a test",
					"protected":       "true",
					"hmac_secret_key": defaultHmacSecretKey, // this relies on TF_FILE_HMAC_SECRET_KEY=test-hmac-secret-key-123 in your environment
				}),
				// want
				getCreateResponse(t, map[string]string{
					"id":              "156113a2ce197ae6899691f2eca8629e0d6707ccafeab8e488b68e0a5a68ec31",
					"name":            "test_protected.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a test",
					"protected":       "true",
					"hmac_secret_key": defaultHmacSecretKey,
				}),
			},
		}
		for _, tc := range testCases {
			t.Run(tc.name, func(t *testing.T) {
				var plannedState LocalResourceModel
				if diags := tc.have.Plan.Get(context.Background(), &plannedState); diags.HasError() {
					t.Errorf("Failed to get planned state: %v", diags)
				}
				plannedProtected := plannedState.Protected.ValueBool()
				plannedHmacSecretKey := plannedState.HmacSecretKey.ValueString()
				plannedDirectory := plannedState.Directory.ValueString()
				plannedName := plannedState.Name.ValueString()
				if plannedProtected && plannedHmacSecretKey == "" {
					t.Setenv("TF_FILE_HMAC_SECRET_KEY", "test-hmac-secret-key-123")
				}
				r := getCreateResponseContainer()
				t.Logf("Creating file with: %+v", tc.have)
				tc.fit.Create(context.Background(), tc.have, &r)
				defer func() {
					if err := tc.fit.client.Delete(plannedDirectory, plannedName); err != nil {
						t.Errorf("Error cleaning up: %v", err)
					}
				}()
				got := r
				if diff := cmp.Diff(tc.want, got); diff != "" {
					t.Errorf("Create() mismatch (-want +got):\n%s", diff)
				}
			})
		}
	})
}

func TestLocalResourceRead(t *testing.T) {
	t.Run("Read function", func(t *testing.T) {
		testCases := []struct {
			name  string
			fit   LocalResource
			have  resource.ReadRequest
			want  resource.ReadResponse
			setup map[string]string
		}{
			{
				"Unprotected",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getReadRequest(t, map[string]string{
					"id":              "60cef95046105ff4522c0c1f1aeeeba43d0d729dbcabdd8846c317c98cac60a2",
					"name":            "read.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is an unprotected read test",
					"protected":       defaultProtected,
					"hmac_secret_key": defaultHmacSecretKey,
				}),
				// want
				getReadResponse(t, map[string]string{
					"id":              "60cef95046105ff4522c0c1f1aeeeba43d0d729dbcabdd8846c317c98cac60a2",
					"name":            "read.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is an unprotected read test",
					"protected":       defaultProtected,
					"hmac_secret_key": defaultHmacSecretKey,
				}),
				map[string]string{
					"mode":      defaultPerm,
					"directory": defaultDirectory,
					"name":      "read.tmp",
					"contents":  "this is an unprotected read test",
				},
			},
			{
				"Unprotected with content update",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getReadRequest(t, map[string]string{
					"id":              "60cef95046105ff4522c0c1f1aeeeba43d0d729dbcabdd8846c317c98cac60a2",
					"name":            "read_content.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is an unprotected read test",
					"protected":       defaultProtected,
					"hmac_secret_key": defaultHmacSecretKey,
				}),
				// want: the id is recalculated with the hard coded key used for unprotected files
				// printf '%s' "this is a change in contents in the real file" | openssl dgst -sha256 -hmac "$UNPROTECTED_KEY"  #.
				getReadResponse(t, map[string]string{
					"id":              "5f083e2e71a762404e4e5fa7d9d1696e28d0752d4d77cb9fc59582a8c3ce666f",
					"name":            "read_content.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a change in contents in the real file",
					"protected":       defaultProtected,
					"hmac_secret_key": defaultHmacSecretKey,
				}),
				// reality
				map[string]string{
					"mode":      defaultPerm,
					"directory": defaultDirectory,
					"name":      "read_content.tmp",
					"contents":  "this is a change in contents in the real file",
				},
			},
			{
				"Protected",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getReadRequest(t, map[string]string{
					"id":              "ec4407ba53b2c40ac2ac18ff7372a6fe6e4f7f8aa04f340503aefc7d9a5fa4e1",
					"name":            "read_protected.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a protected read test",
					"protected":       "true",
					"hmac_secret_key": "this-is-a-test-key",
				}),
				// want
				getReadResponse(t, map[string]string{
					"id":              "ec4407ba53b2c40ac2ac18ff7372a6fe6e4f7f8aa04f340503aefc7d9a5fa4e1",
					"name":            "read_protected.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a protected read test",
					"protected":       "true",
					"hmac_secret_key": "this-is-a-test-key",
				}),
				// reality
				map[string]string{
					"mode":      defaultPerm,
					"directory": defaultDirectory,
					"name":      "read_protected.tmp",
					"contents":  "this is a protected read test",
				},
			},
			{
				"Protected with content update",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getReadRequest(t, map[string]string{
					"id":              "ec4407ba53b2c40ac2ac18ff7372a6fe6e4f7f8aa04f340503aefc7d9a5fa4e1",
					"name":            "read_protected_content.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a protected read test",
					"protected":       "true",
					"hmac_secret_key": "this-is-a-test-key",
				}),
				// want
				getReadResponse(t, map[string]string{
					"id":              "84326116e261654e44ca3cb73fa026580853794062d472bc817b7ec2c82ff648",
					"name":            "read_protected_content.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a change in contents in the real file",
					"protected":       "true",
					"hmac_secret_key": "this-is-a-test-key",
				}),
				// reality
				map[string]string{
					"mode":      defaultPerm,
					"directory": defaultDirectory,
					"name":      "read_protected_content.tmp",
					"contents":  "this is a change in contents in the real file",
				},
			},
			{
				"Protected with mode update",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getReadRequest(t, map[string]string{
					"id":              "ec4407ba53b2c40ac2ac18ff7372a6fe6e4f7f8aa04f340503aefc7d9a5fa4e1",
					"name":            "read_protected_mode.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a protected read test",
					"protected":       "true",
					"hmac_secret_key": "this-is-a-test-key",
				}),
				// want
				getReadResponse(t, map[string]string{
					"id":              "ec4407ba53b2c40ac2ac18ff7372a6fe6e4f7f8aa04f340503aefc7d9a5fa4e1",
					"name":            "read_protected_mode.tmp",
					"directory":       defaultDirectory,
					"permissions":     "0755",
					"contents":        "this is a protected read test",
					"protected":       "true",
					"hmac_secret_key": "this-is-a-test-key",
				}),
				// reality
				map[string]string{
					"mode":      "0755",
					"directory": defaultDirectory,
					"name":      "read_protected_mode.tmp",
					"contents":  "this is a protected read test",
				},
			},
		}
		for _, tc := range testCases {
			t.Run(tc.name, func(t *testing.T) {
				if err := tc.fit.client.Create(tc.setup["directory"], tc.setup["name"], tc.setup["contents"], tc.setup["mode"]); err != nil {
					t.Errorf("Error setting up: %v", err)
				}
				defer func() {
					if err := tc.fit.client.Delete(tc.setup["directory"], tc.setup["name"]); err != nil {
						t.Errorf("Error tearing down: %v", err)
					}
				}()
				r := getReadResponseContainer()
				tc.fit.Read(context.Background(), tc.have, &r)
				got := r
				if diff := cmp.Diff(tc.want, got); diff != "" {
					t.Errorf("Read() mismatch (-want +got):\n%s", diff)
				}
			})
		}
	})
}

// TestLocalResourceReadDriftKey checks that Read only moves a protected file's contents and id to drifted contents
// with a key that verifies the prior id, so a wrong key can't recalculate an id that ModifyPlan then accepts.
// Without such a key Read fails and writes no state, so the prior contents and id stay and a later refresh with
// the key can still verify them.
func TestLocalResourceReadDriftKey(t *testing.T) {
	const (
		name          = "read_drift_key.tmp"
		priorContents = "this is a test"
		newContents   = "this is a change in contents in the real file"
		envKey        = "test-hmac-secret-key-123"
		wrongKey      = "not-the-key"
	)
	// HMAC-SHA256 of "this is a test" with the key "test-hmac-secret-key-123".
	priorID := "156113a2ce197ae6899691f2eca8629e0d6707ccafeab8e488b68e0a5a68ec31"
	recalculatedID, err := calculateID(newContents, envKey)
	if err != nil {
		t.Fatalf("calculateID() error: %v", err)
	}
	testCases := []struct {
		name     string
		stateKey string
		env      string
		wantID   string // empty when Read must fail
	}{
		{"environment key verifies the prior id", "", envKey, recalculatedID},
		{"saved key verifies the prior id", envKey, "", recalculatedID},
		{"saved key is wrong, environment key verifies", wrongKey, envKey, recalculatedID},
		{"wrong environment key fails and keeps the prior state", "", wrongKey, ""},
		{"wrong saved key fails and keeps the prior state", wrongKey, "", ""},
		{"no key fails and keeps the prior state", "", "", ""},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("TF_FILE_HMAC_SECRET_KEY", tc.env)
			fit := LocalResource{client: &c.MemoryFileClient{}}
			if err := fit.client.Create(defaultDirectory, name, newContents, defaultPerm); err != nil {
				t.Fatalf("Error setting up: %v", err)
			}
			defer func() {
				if err := fit.client.Delete(defaultDirectory, name); err != nil {
					t.Errorf("Error tearing down: %v", err)
				}
			}()
			state := map[string]string{
				"id":              priorID,
				"name":            name,
				"directory":       defaultDirectory,
				"permissions":     defaultPerm,
				"contents":        priorContents,
				"protected":       "true",
				"hmac_secret_key": tc.stateKey,
			}
			r := getReadResponseContainer()
			fit.Read(context.Background(), getReadRequest(t, state), &r)
			if tc.wantID == "" {
				if !r.Diagnostics.HasError() {
					t.Fatalf("Read() succeeded, want an error for drift without a verifying key")
				}
				if detail := r.Diagnostics.Errors()[0].Detail(); !strings.Contains(detail, "changed outside Terraform") {
					t.Errorf("Read() error = %q, want it to say the file changed outside Terraform", detail)
				}
				if !r.State.Raw.IsNull() {
					t.Errorf("Read() wrote state %v, want the prior state kept", r.State.Raw)
				}
				return
			}
			want := map[string]string{}
			for k, v := range state {
				want[k] = v
			}
			want["contents"] = newContents
			want["id"] = tc.wantID
			if diff := cmp.Diff(getReadResponse(t, want), r); diff != "" {
				t.Errorf("Read() mismatch (-want +got):\n%s", diff)
			}
		})
	}
}
func TestLocalResourceUpdate(t *testing.T) {
	t.Run("Update function", func(t *testing.T) {
		testCases := []struct {
			name  string
			fit   LocalResource
			have  resource.UpdateRequest
			want  resource.UpdateResponse
			setup map[string]string
		}{
			{
				"Basic test",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getUpdateRequest(t, map[string]map[string]string{
					"priorState": {
						"id":              defaultID,
						"name":            "update_basic.tmp",
						"directory":       defaultDirectory,
						"permissions":     defaultPerm,
						"contents":        "this is an update test",
						"protected":       defaultProtected,
						"hmac_secret_key": defaultHmacSecretKey,
					},
					"plan": {
						"id":              defaultID,
						"name":            "update_basic.tmp",
						"directory":       defaultDirectory,
						"permissions":     defaultPerm,
						"contents":        "this is a basic update test",
						"protected":       defaultProtected,
						"hmac_secret_key": defaultHmacSecretKey,
					},
				}),
				// want
				getUpdateResponse(t, map[string]string{
					"id":              "0ec41eee6c157a3f7e50b78d586ee2ddb4d6e93b6de8bdf6d9354cf720e89549",
					"name":            "update_basic.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a basic update test",
					"protected":       defaultProtected,
					"hmac_secret_key": defaultHmacSecretKey,
				}),
				// setup
				map[string]string{
					"mode":      defaultPerm,
					"directory": defaultDirectory,
					"name":      "update_basic.tmp",
					"contents":  "this is an update test",
				},
			},
		}
		for _, tc := range testCases {
			t.Run(tc.name, func(t *testing.T) {
				if err := tc.fit.client.Create(tc.setup["directory"], tc.setup["name"], tc.setup["contents"], tc.setup["mode"]); err != nil {
					t.Errorf("Error setting up: %v", err)
				}
				defer func() {
					if err := tc.fit.client.Delete(tc.setup["directory"], tc.setup["name"]); err != nil {
						t.Errorf("Error tearing down: %v", err)
					}
				}()
				r := getUpdateResponseContainer()
				tc.fit.Update(context.Background(), tc.have, &r)
				got := r
				var plannedState LocalResourceModel
				if diags := tc.have.Plan.Get(context.Background(), &plannedState); diags.HasError() {
					t.Errorf("Failed to get planned state: %v", diags)
				}
				plannedContents := plannedState.Contents.ValueString()
				_, contentsAfterUpdate, err := tc.fit.client.Read(plannedState.Directory.ValueString(), plannedState.Name.ValueString())
				if err != nil {
					t.Errorf("Failed to read file for update verification: %s", err)
				}
				if contentsAfterUpdate != plannedContents {
					t.Errorf("File content was not updated correctly. Got %q, want %q", contentsAfterUpdate, plannedContents)
				}
				if diff := cmp.Diff(tc.want, got); diff != "" {
					t.Errorf("Update() mismatch (-want +got):\n%s", diff)
				}
			})
		}
	})
}

func TestLocalResourceDelete(t *testing.T) {
	t.Run("Delete function", func(t *testing.T) {
		testCases := []struct {
			name  string
			fit   LocalResource
			have  resource.DeleteRequest
			want  resource.DeleteResponse
			setup map[string]string
		}{
			{
				"Basic test",
				LocalResource{client: &c.MemoryFileClient{}},
				// have
				getDeleteRequest(t, map[string]string{
					"id":              "fd6fb8621c4850c228190f4d448ce30881a32609d6b4c7341d48d0027e597567",
					"name":            "delete.tmp",
					"directory":       defaultDirectory,
					"permissions":     defaultPerm,
					"contents":        "this is a delete test",
					"protected":       defaultProtected,
					"hmac_secret_key": defaultHmacSecretKey,
				}),
				// want
				getDeleteResponse(),
				// setup
				map[string]string{
					"mode":      defaultPerm,
					"directory": defaultDirectory,
					"name":      "delete.tmp",
					"contents":  "this is a delete test",
				},
			},
		}
		for _, tc := range testCases {
			t.Run(tc.name, func(t *testing.T) {
				if err := tc.fit.client.Create(tc.setup["directory"], tc.setup["name"], tc.setup["contents"], tc.setup["mode"]); err != nil {
					t.Errorf("Error setting up: %v", err)
				}
				r := getDeleteResponseContainer()
				tc.fit.Delete(context.Background(), tc.have, &r)
				got := r
				// Verify the file was actually deleted from disk
				if _, c, err := tc.fit.client.Read(tc.setup["directory"], tc.setup["name"]); err == nil || err.Error() != "file not found" {
					if err == nil {
						t.Errorf("Expected file to be delete, but it still exists. File contents: %s", c)
					}
					t.Errorf("Expected file to be deleted, but it still exists. Error: %s", err.Error())
				}
				// verify that the file was removed from state
				if diff := cmp.Diff(tc.want, got); diff != "" {
					t.Errorf("Update() mismatch (-want +got):\n%s", diff)
				}
			})
		}
	})
}

// protectedKeyTestID is the id of protectedKeyTestContents under protectedKeyTestKey.
const (
	protectedKeyTestKey      = "this-is-a-test-key"
	protectedKeyTestContents = "this is a test"
	protectedKeyTestID       = "4ccd8ec7ea24e0524c8aba459fbf3a2649ec3cd96a1c8f9dfb326cc57a9d3127"
)

// protectedFile returns the attributes of a protected file whose key is saved in state.
func protectedFile(perm string) map[string]string {
	return map[string]string{
		"id":              protectedKeyTestID,
		"name":            "protected_keys.tmp",
		"directory":       defaultDirectory,
		"permissions":     perm,
		"contents":        protectedKeyTestContents,
		"protected":       "true",
		"hmac_secret_key": protectedKeyTestKey,
	}
}

// TestLocalResourceUpdateProtectedKeys checks that only a key supplied by the person running
// Terraform (the hmac_secret_key argument or the environment variable) authorizes an update to a
// protected file. The key saved in state never does: anyone who can read the state has it.
func TestLocalResourceUpdateProtectedKeys(t *testing.T) {
	withoutKey := protectedFile("0644")
	withoutKey["hmac_secret_key"] = ""
	testCases := []struct {
		name    string
		env     string
		config  map[string]string
		wantErr string
	}{
		{name: "key in the configuration", config: protectedFile("0644")},
		{name: "key in the environment after removing the argument", env: protectedKeyTestKey, config: withoutKey},
		{name: "key saved in state only", config: withoutKey, wantErr: "no hmac secret key was provided"},
		{name: "wrong key in the environment", env: "the-wrong-key", config: withoutKey, wantErr: "doesn't match our calculations"},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(hmacSecretKeyEnv, tc.env)
			fit := LocalResource{client: &c.MemoryFileClient{}}
			if err := fit.client.Create(defaultDirectory, "protected_keys.tmp", protectedKeyTestContents, defaultPerm); err != nil {
				t.Fatalf("Error setting up: %v", err)
			}
			// UseStateForUnknown plans the key saved in state when the argument is removed.
			req := getUpdateRequest(t, map[string]map[string]string{
				"priorState": protectedFile(defaultPerm),
				"plan":       protectedFile("0644"),
				"config":     tc.config,
			})
			r := getUpdateResponseContainer()
			fit.Update(context.Background(), req, &r)
			perm, _, err := fit.client.Read(defaultDirectory, "protected_keys.tmp")
			if err != nil {
				t.Fatalf("Failed to read file after update: %v", err)
			}
			if tc.wantErr == "" {
				if r.Diagnostics.HasError() {
					t.Fatalf("Update() returned errors: %v", r.Diagnostics)
				}
				if perm != "0644" {
					t.Errorf("permissions after update = %s, want 0644", perm)
				}
				return
			}
			if !r.Diagnostics.HasError() {
				t.Fatalf("Update() succeeded, want an error containing %q", tc.wantErr)
			}
			if got := r.Diagnostics.Errors()[0].Detail(); !strings.Contains(got, tc.wantErr) {
				t.Errorf("Update() error = %q, want it to contain %q", got, tc.wantErr)
			}
			if perm != defaultPerm {
				t.Errorf("permissions after a rejected update = %s, want %s", perm, defaultPerm)
			}
		})
	}
}

// TestLocalResourceDeleteProtectedKeys checks that deleting a protected file needs the key in the
// environment: Terraform doesn't send the configuration to Delete, and the key saved in state
// never authorizes a change.
func TestLocalResourceDeleteProtectedKeys(t *testing.T) {
	testCases := []struct {
		name    string
		env     string
		wantErr string
	}{
		{name: "key in the environment", env: protectedKeyTestKey},
		{name: "key saved in state only", wantErr: "no hmac secret key was provided"},
		{name: "wrong key in the environment", env: "the-wrong-key", wantErr: "doesn't match our calculations"},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(hmacSecretKeyEnv, tc.env)
			fit := LocalResource{client: &c.MemoryFileClient{}}
			if err := fit.client.Create(defaultDirectory, "protected_keys.tmp", protectedKeyTestContents, defaultPerm); err != nil {
				t.Fatalf("Error setting up: %v", err)
			}
			r := getDeleteResponseContainer()
			fit.Delete(context.Background(), getDeleteRequest(t, protectedFile(defaultPerm)), &r)
			_, _, err := fit.client.Read(defaultDirectory, "protected_keys.tmp")
			if tc.wantErr == "" {
				if r.Diagnostics.HasError() {
					t.Fatalf("Delete() returned errors: %v", r.Diagnostics)
				}
				if err == nil || err.Error() != "file not found" {
					t.Errorf("file still exists after delete (read error: %v)", err)
				}
				return
			}
			if !r.Diagnostics.HasError() {
				t.Fatalf("Delete() succeeded, want an error containing %q", tc.wantErr)
			}
			if got := r.Diagnostics.Errors()[0].Detail(); !strings.Contains(got, tc.wantErr) {
				t.Errorf("Delete() error = %q, want it to contain %q", got, tc.wantErr)
			}
			if err != nil {
				t.Errorf("file is gone after a rejected delete: %v", err)
			}
		})
	}
}

// TestLocalResourceApplyRejectsUnprotectedKey checks that Create and Update reject a key on an
// unprotected file that was only known at apply time, so ValidateConfig couldn't check it, before
// they write anything.
func TestLocalResourceApplyRejectsUnprotectedKey(t *testing.T) {
	unprotected := func(name string, contents string, key string) map[string]string {
		return map[string]string{
			"id":              "",
			"name":            name,
			"directory":       defaultDirectory,
			"permissions":     defaultPerm,
			"contents":        contents,
			"protected":       "false",
			"hmac_secret_key": key,
		}
	}
	requireRejected := func(t *testing.T, diags diag.Diagnostics) {
		t.Helper()
		if !diags.HasError() {
			t.Fatal("succeeded with a key on an unprotected file")
		}
		if got := diags.Errors()[0].Summary(); got != "Key set on an unprotected file" {
			t.Errorf("error summary = %q", got)
		}
	}
	t.Run("Create", func(t *testing.T) {
		// An empty protected is unset: unknown in the plan (it is computed) and null in the config.
		for _, protected := range []string{"false", ""} {
			t.Run("protected="+strconv.Quote(protected), func(t *testing.T) {
				const name = "unprotected_key_create.tmp"
				fit := LocalResource{client: &c.MemoryFileClient{}}
				data := unprotected(name, "new contents", "apply-time-key")
				data["protected"] = protected
				r := getCreateResponseContainer()
				fit.Create(context.Background(), getCreateRequest(t, data), &r)
				requireRejected(t, r.Diagnostics)
				if _, _, err := fit.client.Read(defaultDirectory, name); err == nil || err.Error() != "file not found" {
					t.Errorf("file was written by a rejected create (read error: %v)", err)
				}
			})
		}
	})
	t.Run("Update", func(t *testing.T) {
		// Protected forces a replacement, so state and plan agree; only the config can leave it unset.
		for _, protected := range []string{"false", ""} {
			t.Run("protected="+strconv.Quote(protected), func(t *testing.T) {
				const name = "unprotected_key_update.tmp"
				fit := LocalResource{client: &c.MemoryFileClient{}}
				if err := fit.client.Create(defaultDirectory, name, "old contents", defaultPerm); err != nil {
					t.Fatalf("Error setting up: %v", err)
				}
				t.Cleanup(func() { _ = fit.client.Delete(defaultDirectory, name) })
				prior := unprotected(name, "old contents", "")
				prior["id"] = "prior-id"
				config := unprotected(name, "new contents", "apply-time-key")
				config["protected"] = protected
				r := getUpdateResponseContainer()
				fit.Update(context.Background(), getUpdateRequest(t, map[string]map[string]string{
					"priorState": prior,
					"plan":       unprotected(name, "new contents", "apply-time-key"),
					"config":     config,
				}), &r)
				requireRejected(t, r.Diagnostics)
				_, contents, err := fit.client.Read(defaultDirectory, name)
				if err != nil {
					t.Fatalf("Failed to read file after update: %v", err)
				}
				if contents != "old contents" {
					t.Errorf("contents after a rejected update = %q, want %q", contents, "old contents")
				}
			})
		}
	})
}

// *** Test Helper Functions *** //

func getCreateRequest(t *testing.T, data map[string]string) resource.CreateRequest {
	planMap := make(map[string]tftypes.Value)
	for key, value := range data {
		if slices.Contains(booleanFields, key) { // booleanFields is a constant
			if value == "" {
				planMap[key] = tftypes.NewValue(tftypes.Bool, tftypes.UnknownValue)
			} else {
				v, err := strconv.ParseBool(value)
				if err != nil {
					t.Errorf("Error converting %s to bool %s: ", value, err.Error())
				}
				planMap[key] = tftypes.NewValue(tftypes.Bool, v)
			}
		} else {
			if value == "" {
				planMap[key] = tftypes.NewValue(tftypes.String, tftypes.UnknownValue)
			} else {
				planMap[key] = tftypes.NewValue(tftypes.String, value)
			}
		}
	}
	planValue := tftypes.NewValue(getObjectAttributeTypes(), planMap)
	return resource.CreateRequest{
		Config: getConfig(t, data),
		Plan: tfsdk.Plan{
			Raw:    planValue,
			Schema: getLocalResourceSchema().Schema,
		},
	}
}

// getConfig builds the configuration that matches a plan: values that are empty in the plan
// (computed by the provider) aren't configured.
func getConfig(t *testing.T, data map[string]string) tfsdk.Config {
	configMap := make(map[string]tftypes.Value)
	for key, attrType := range getObjectAttributeTypes().AttributeTypes {
		value := data[key]
		switch {
		case value == "":
			configMap[key] = tftypes.NewValue(attrType, nil)
		case attrType.Is(tftypes.Bool):
			v, err := strconv.ParseBool(value)
			if err != nil {
				t.Errorf("Error converting %s to bool %s: ", value, err.Error())
			}
			configMap[key] = tftypes.NewValue(tftypes.Bool, v)
		default:
			configMap[key] = tftypes.NewValue(tftypes.String, value)
		}
	}
	return tfsdk.Config{
		Raw:    tftypes.NewValue(getObjectAttributeTypes(), configMap),
		Schema: getLocalResourceSchema().Schema,
	}
}
func getCreateResponseContainer() resource.CreateResponse {
	return resource.CreateResponse{
		State: tfsdk.State{Schema: getLocalResourceSchema().Schema},
	}
}
func getCreateResponse(t *testing.T, data map[string]string) resource.CreateResponse {
	stateMap := make(map[string]tftypes.Value)
	for key, value := range data {
		if slices.Contains(booleanFields, key) { // booleanFields is a constant
			v, err := strconv.ParseBool(value)
			if err != nil {
				t.Errorf("Error converting %s to bool %s: ", value, err.Error())
			}
			stateMap[key] = tftypes.NewValue(tftypes.Bool, v)
		} else {
			stateMap[key] = tftypes.NewValue(tftypes.String, value)
		}
	}
	stateValue := tftypes.NewValue(getObjectAttributeTypes(), stateMap)
	return resource.CreateResponse{
		State: tfsdk.State{
			Raw:    stateValue,
			Schema: getLocalResourceSchema().Schema,
		},
	}
}

func getReadRequest(t *testing.T, data map[string]string) resource.ReadRequest {
	stateMap := make(map[string]tftypes.Value)
	for key, value := range data {
		if slices.Contains(booleanFields, key) { // booleanFields is a constant
			v, err := strconv.ParseBool(value)
			if err != nil {
				t.Errorf("Error converting %s to bool %s: ", value, err.Error())
			}
			stateMap[key] = tftypes.NewValue(tftypes.Bool, v)
		} else {
			stateMap[key] = tftypes.NewValue(tftypes.String, value)
		}
	}
	stateValue := tftypes.NewValue(getObjectAttributeTypes(), stateMap)
	return resource.ReadRequest{
		State: tfsdk.State{
			Raw:    stateValue,
			Schema: getLocalResourceSchema().Schema,
		},
	}
}
func getReadResponseContainer() resource.ReadResponse {
	return resource.ReadResponse{
		State: tfsdk.State{Schema: getLocalResourceSchema().Schema},
	}
}
func getReadResponse(t *testing.T, data map[string]string) resource.ReadResponse {
	stateMap := make(map[string]tftypes.Value)
	for key, value := range data {
		if slices.Contains(booleanFields, key) { // booleanFields is a constant
			v, err := strconv.ParseBool(value)
			if err != nil {
				t.Errorf("Error converting %s to bool %s: ", value, err.Error())
			}
			stateMap[key] = tftypes.NewValue(tftypes.Bool, v)
		} else {
			stateMap[key] = tftypes.NewValue(tftypes.String, value)
		}
	}
	stateValue := tftypes.NewValue(getObjectAttributeTypes(), stateMap)
	return resource.ReadResponse{
		State: tfsdk.State{
			Raw:    stateValue,
			Schema: getLocalResourceSchema().Schema,
		},
	}
}

func getUpdateRequest(t *testing.T, data map[string]map[string]string) resource.UpdateRequest {
	stateMap := make(map[string]tftypes.Value)
	for key, value := range data["priorState"] {
		if slices.Contains(booleanFields, key) { // booleanFields is a constant
			v, err := strconv.ParseBool(value)
			if err != nil {
				t.Errorf("Error converting %s to bool %s: ", value, err.Error())
			}
			stateMap[key] = tftypes.NewValue(tftypes.Bool, v)
		} else {
			stateMap[key] = tftypes.NewValue(tftypes.String, value)
		}
	}
	priorStateValue := tftypes.NewValue(getObjectAttributeTypes(), stateMap)

	planMap := make(map[string]tftypes.Value)
	for key, value := range data["plan"] {
		if slices.Contains(booleanFields, key) { // booleanFields is a constant
			if value == "" {
				planMap[key] = tftypes.NewValue(tftypes.Bool, tftypes.UnknownValue)
			} else {
				v, err := strconv.ParseBool(value)
				if err != nil {
					t.Errorf("Error converting %s to bool %s: ", value, err.Error())
				}
				planMap[key] = tftypes.NewValue(tftypes.Bool, v)
			}
		} else {
			if value == "" {
				planMap[key] = tftypes.NewValue(tftypes.String, tftypes.UnknownValue)
			} else {
				planMap[key] = tftypes.NewValue(tftypes.String, value)
			}
		}
	}
	planValue := tftypes.NewValue(getObjectAttributeTypes(), planMap)

	config := data["config"]
	if config == nil {
		config = data["plan"]
	}
	return resource.UpdateRequest{
		Config: getConfig(t, config),
		State: tfsdk.State{
			Raw:    priorStateValue,
			Schema: getLocalResourceSchema().Schema,
		},
		Plan: tfsdk.Plan{
			Raw:    planValue,
			Schema: getLocalResourceSchema().Schema,
		},
	}
}
func getUpdateResponseContainer() resource.UpdateResponse {
	return resource.UpdateResponse{
		State: tfsdk.State{Schema: getLocalResourceSchema().Schema},
	}
}
func getUpdateResponse(t *testing.T, data map[string]string) resource.UpdateResponse {
	stateMap := make(map[string]tftypes.Value)
	for key, value := range data {
		if slices.Contains(booleanFields, key) { // booleanFields is a constant
			v, err := strconv.ParseBool(value)
			if err != nil {
				t.Errorf("Error converting %s to bool %s: ", value, err.Error())
			}
			stateMap[key] = tftypes.NewValue(tftypes.Bool, v)
		} else {
			stateMap[key] = tftypes.NewValue(tftypes.String, value)
		}
	}
	stateValue := tftypes.NewValue(getObjectAttributeTypes(), stateMap)
	return resource.UpdateResponse{
		State: tfsdk.State{
			Raw:    stateValue,
			Schema: getLocalResourceSchema().Schema,
		},
	}
}

func getDeleteRequest(t *testing.T, data map[string]string) resource.DeleteRequest {
	stateMap := make(map[string]tftypes.Value)
	for key, value := range data {
		if slices.Contains(booleanFields, key) { // booleanFields is a constant
			v, err := strconv.ParseBool(value)
			if err != nil {
				t.Errorf("Error converting %s to bool %s: ", value, err.Error())
			}
			stateMap[key] = tftypes.NewValue(tftypes.Bool, v)
		} else {
			stateMap[key] = tftypes.NewValue(tftypes.String, value)
		}
	}
	stateValue := tftypes.NewValue(getObjectAttributeTypes(), stateMap)
	return resource.DeleteRequest{
		State: tfsdk.State{
			Raw:    stateValue,
			Schema: getLocalResourceSchema().Schema,
		},
	}
}
func getDeleteResponseContainer() resource.DeleteResponse {
	// A delete response does not need a schema as it results in a null state.
	return resource.DeleteResponse{}
}
func getDeleteResponse() resource.DeleteResponse {
	return resource.DeleteResponse{
		State: tfsdk.State{
			Raw:    tftypes.Value{},
			Schema: nil,
		},
	}
}

func getObjectAttributeTypes() tftypes.Object {
	return tftypes.Object{
		AttributeTypes: map[string]tftypes.Type{
			"id":              tftypes.String,
			"name":            tftypes.String,
			"directory":       tftypes.String,
			"permissions":     tftypes.String,
			"contents":        tftypes.String,
			"hmac_secret_key": tftypes.String,
			"protected":       tftypes.Bool,
		},
	}
}

func getLocalResourceSchema() *resource.SchemaResponse {
	var testResource LocalResource
	r := &resource.SchemaResponse{}
	testResource.Schema(context.Background(), resource.SchemaRequest{}, r)
	return r
}
