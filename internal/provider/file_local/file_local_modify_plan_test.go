package file_local

import (
	"context"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

const (
	planTestKey      = "plan-test-key"
	planTestContents = "protected contents"
	// printf '%s' "protected contents" | openssl dgst -sha256 -hmac "plan-test-key"  #.
	planTestID = "ff255e6e21d7c9efff820b1fe9ee418c852385e3e7941fb11ed1805cfbe0a2a0"
	// printf '%s' "protected contents" | openssl dgst -sha256 -hmac "the-new-key"  #.
	rotatedID = "06871ecd9d8a533521227fa288b88b3173abfb8377ba85c03b945ea5e202f384"
)

// unknown marks an attribute value that is only known at apply time.
var unknown = struct{}{}

// planObject builds a file_local object value. Strings and bools are set as given, `unknown`
// becomes an unknown value, and attributes that aren't given are null.
func planObject(attrs map[string]any) tftypes.Value {
	objectType := getObjectAttributeTypes()
	values := make(map[string]tftypes.Value, len(objectType.AttributeTypes))
	for name, attrType := range objectType.AttributeTypes {
		v, ok := attrs[name]
		switch {
		case !ok:
			values[name] = tftypes.NewValue(attrType, nil)
		case v == unknown:
			values[name] = tftypes.NewValue(attrType, tftypes.UnknownValue)
		default:
			values[name] = tftypes.NewValue(attrType, v)
		}
	}
	return tftypes.NewValue(objectType, values)
}

func protectedAttrs(id any, key any) map[string]any {
	attrs := map[string]any{
		"id":          id,
		"name":        "protected.txt",
		"directory":   defaultDirectory,
		"permissions": defaultPerm,
		"contents":    planTestContents,
		"protected":   true,
	}
	if key != nil {
		attrs["hmac_secret_key"] = key
	}
	return attrs
}

// withChangedPermissions returns attrs with the permissions attribute changed to "0644".
func withChangedPermissions(attrs map[string]any) map[string]any {
	attrs["permissions"] = "0644"
	return attrs
}

// withAttr returns a copy of attrs with name set to value, or removed when value is nil.
func withAttr(attrs map[string]any, name string, value any) map[string]any {
	out := make(map[string]any, len(attrs)+1)
	for k, v := range attrs {
		out[k] = v
	}
	if value == nil {
		delete(out, name)
	} else {
		out[name] = value
	}
	return out
}

func withKey(attrs map[string]any, key any) map[string]any {
	return withAttr(attrs, "hmac_secret_key", key)
}

func withProtected(attrs map[string]any, protected any) map[string]any {
	return withAttr(attrs, "protected", protected)
}

func withoutProtected(attrs map[string]any) map[string]any {
	return withAttr(attrs, "protected", nil)
}

func modifyPlanRequest(config, plan, state map[string]any) resource.ModifyPlanRequest {
	schema := getLocalResourceSchema().Schema
	null := tftypes.NewValue(getObjectAttributeTypes(), nil)
	req := resource.ModifyPlanRequest{
		Config: tfsdk.Config{Raw: null, Schema: schema},
		Plan:   tfsdk.Plan{Raw: null, Schema: schema},
		State:  tfsdk.State{Raw: null, Schema: schema},
	}
	if config != nil {
		req.Config.Raw = planObject(config)
	}
	if plan != nil {
		req.Plan.Raw = planObject(plan)
	}
	if state != nil {
		req.State.Raw = planObject(state)
	}
	return req
}

func TestLocalResourceModifyPlan(t *testing.T) {
	unprotected := map[string]any{
		"id":          "60cef95046105ff4522c0c1f1aeeeba43d0d729dbcabdd8846c317c98cac60a2",
		"name":        "unprotected.txt",
		"directory":   defaultDirectory,
		"permissions": defaultPerm,
		"contents":    "this is an unprotected read test",
		"protected":   false,
	}
	// the plan holds an unknown key when the argument isn't configured
	plannedEnvCreate := protectedAttrs(planTestID, unknown)

	testCases := []struct {
		name    string
		env     string
		req     resource.ModifyPlanRequest
		wantErr string
	}{
		{
			name: "create with the key in the environment",
			env:  planTestKey,
			req:  modifyPlanRequest(protectedAttrs(planTestID, nil), plannedEnvCreate, nil),
		},
		{
			name: "create with the key in the configuration",
			req:  modifyPlanRequest(protectedAttrs(planTestID, planTestKey), protectedAttrs(planTestID, planTestKey), nil),
		},
		{
			name:    "create without a key",
			req:     modifyPlanRequest(protectedAttrs(planTestID, nil), plannedEnvCreate, nil),
			wantErr: "no hmac secret key was provided",
		},
		{
			name:    "create with the wrong key in the environment",
			env:     "the-wrong-key",
			req:     modifyPlanRequest(protectedAttrs(planTestID, nil), plannedEnvCreate, nil),
			wantErr: "doesn't match our calculations",
		},
		{
			name:    "create with an id that doesn't match the contents",
			env:     planTestKey,
			req:     modifyPlanRequest(protectedAttrs("not-the-id", nil), protectedAttrs("not-the-id", unknown), nil),
			wantErr: "doesn't match our calculations",
		},
		{
			name: "create with an id known only at apply time",
			req:  modifyPlanRequest(protectedAttrs(unknown, nil), protectedAttrs(unknown, unknown), nil),
		},
		{
			name: "create with a key known only at apply time",
			req:  modifyPlanRequest(protectedAttrs(planTestID, unknown), protectedAttrs(planTestID, unknown), nil),
		},
		{
			name: "create an unprotected file without a key",
			req:  modifyPlanRequest(unprotected, unprotected, nil),
		},
		{
			name: "no-op with the key in the environment",
			env:  planTestKey,
			req:  modifyPlanRequest(protectedAttrs(planTestID, nil), protectedAttrs(planTestID, ""), protectedAttrs(planTestID, "")),
		},
		{
			name: "no-op without a key",
			req:  modifyPlanRequest(protectedAttrs(planTestID, nil), protectedAttrs(planTestID, ""), protectedAttrs(planTestID, "")),
		},
		{
			name: "no-op with the wrong key in the environment",
			env:  "the-wrong-key",
			req:  modifyPlanRequest(protectedAttrs(planTestID, nil), protectedAttrs(planTestID, ""), protectedAttrs(planTestID, "")),
		},
		{
			name:    "permissions change without a key",
			req:     modifyPlanRequest(withChangedPermissions(protectedAttrs(planTestID, nil)), withChangedPermissions(protectedAttrs(planTestID, "")), protectedAttrs(planTestID, "")),
			wantErr: "existing file's id can't be verified",
		},
		{
			name: "update verifies the existing file with the key in the configuration",
			req: modifyPlanRequest(
				withChangedPermissions(protectedAttrs(planTestID, planTestKey)),
				withChangedPermissions(protectedAttrs(planTestID, planTestKey)),
				protectedAttrs(planTestID, planTestKey),
			),
		},
		{
			name: "update verifies the existing file with the key in the environment",
			env:  planTestKey,
			req: modifyPlanRequest(
				withChangedPermissions(protectedAttrs(planTestID, nil)),
				withChangedPermissions(protectedAttrs(planTestID, planTestKey)),
				protectedAttrs(planTestID, planTestKey),
			),
		},
		{
			// UseStateForUnknown plans the key saved in state, so a plan that changes nothing else is a no-op.
			name: "no-op after removing the key argument needs no key",
			req:  modifyPlanRequest(protectedAttrs(planTestID, nil), protectedAttrs(planTestID, planTestKey), protectedAttrs(planTestID, planTestKey)),
		},
		{
			// Anyone who can read the state has the saved key, so it never authorizes a change.
			name: "update after removing the key argument rejects the key saved in state",
			req: modifyPlanRequest(
				withChangedPermissions(protectedAttrs(planTestID, nil)),
				withChangedPermissions(protectedAttrs(planTestID, planTestKey)),
				protectedAttrs(planTestID, planTestKey),
			),
			wantErr: "existing file's id can't be verified",
		},
		{
			name: "update with a configured key that is only known at apply time is verified at apply time",
			req: modifyPlanRequest(
				withChangedPermissions(protectedAttrs(planTestID, unknown)),
				withChangedPermissions(protectedAttrs(planTestID, unknown)),
				protectedAttrs(planTestID, planTestKey),
			),
		},
		{
			// Rotating the key replaces the file: the old key in the environment verifies the
			// existing file and the new key in the configuration verifies the new one.
			name: "key rotation with the old key in the environment",
			env:  planTestKey,
			req: modifyPlanRequest(
				protectedAttrs(rotatedID, "the-new-key"),
				protectedAttrs(rotatedID, "the-new-key"),
				protectedAttrs(planTestID, planTestKey),
			),
		},
		{
			name: "key rotation without the old key",
			req: modifyPlanRequest(
				protectedAttrs(rotatedID, "the-new-key"),
				protectedAttrs(rotatedID, "the-new-key"),
				protectedAttrs(planTestID, planTestKey),
			),
			wantErr: "existing file's id can't be verified",
		},
		{
			name:    "update from a protected file without a key",
			req:     modifyPlanRequest(unprotected, unprotected, protectedAttrs(planTestID, "")),
			wantErr: "existing file's id can't be verified",
		},
		{
			name: "destroy with the key in the environment",
			env:  planTestKey,
			req:  modifyPlanRequest(nil, nil, protectedAttrs(planTestID, "")),
		},
		{
			name:    "destroy without a key",
			req:     modifyPlanRequest(nil, nil, protectedAttrs(planTestID, "")),
			wantErr: "existing file's id can't be verified",
		},
		{
			// Terraform sends no configuration when it plans a destroy, so only the environment authorizes it.
			name:    "destroy rejects the key saved in state",
			req:     modifyPlanRequest(nil, nil, protectedAttrs(planTestID, planTestKey)),
			wantErr: "no hmac secret key was provided",
		},
		{
			name:    "destroy with the wrong key in the environment",
			env:     "the-wrong-key",
			req:     modifyPlanRequest(nil, nil, protectedAttrs(planTestID, "")),
			wantErr: "doesn't match our calculations",
		},
		{
			name: "destroy an unprotected file without a key",
			req:  modifyPlanRequest(nil, nil, unprotected),
		},
		{
			// The key forces a replacement, so rejecting it at apply time would come after the
			// old file is destroyed.
			name:    "create an unprotected file with a key known only at apply time",
			req:     modifyPlanRequest(withKey(unprotected, unknown), withKey(unprotected, unknown), nil),
			wantErr: "only known at apply time",
		},
		{
			// An unset protected is null in the config and unknown in the plan (it is computed).
			name:    "create with protected unset and a key known only at apply time",
			req:     modifyPlanRequest(withoutProtected(withKey(unprotected, unknown)), withKey(withProtected(unprotected, unknown), unknown), nil),
			wantErr: "only known at apply time",
		},
		{
			name:    "replace an unprotected file with a key known only at apply time",
			req:     modifyPlanRequest(withKey(unprotected, unknown), withKey(unprotected, unknown), withKey(unprotected, "")),
			wantErr: "only known at apply time",
		},
		{
			name: "protected and key both known only at apply time",
			req:  modifyPlanRequest(withKey(withProtected(unprotected, unknown), unknown), withKey(withProtected(unprotected, unknown), unknown), nil),
		},
		{
			// Creating destroys nothing, so Create can still reject the key if protected resolves to false.
			name: "create with a key and protected known only at apply time",
			req:  modifyPlanRequest(withKey(withProtected(unprotected, unknown), planTestKey), withKey(withProtected(unprotected, unknown), planTestKey), nil),
		},
		{
			// protected forces a replacement, so if it resolved to false Create would reject the key
			// after the existing file was destroyed.
			name: "replace with a key and protected known only at apply time",
			req: modifyPlanRequest(
				withKey(withProtected(unprotected, unknown), planTestKey),
				withKey(withProtected(unprotected, unknown), planTestKey),
				withKey(unprotected, ""),
			),
			wantErr: "can't be checked against hmac_secret_key",
		},
		{
			name: "replace with protected and key both known only at apply time",
			req: modifyPlanRequest(
				withKey(withProtected(unprotected, unknown), unknown),
				withKey(withProtected(unprotected, unknown), unknown),
				withKey(unprotected, ""),
			),
			wantErr: "can't be checked against hmac_secret_key",
		},
		{
			// Without a configured key there is no key to reject; Create verifies the id once
			// protected is known.
			name: "replace with protected known only at apply time and no key configured",
			req: modifyPlanRequest(
				withProtected(unprotected, unknown),
				withKey(withProtected(unprotected, unknown), unknown),
				withKey(unprotected, ""),
			),
		},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(hmacSecretKeyEnv, tc.env)
			r := &LocalResource{}
			resp := resource.ModifyPlanResponse{Plan: tc.req.Plan}
			r.ModifyPlan(context.Background(), tc.req, &resp)
			if tc.wantErr == "" {
				if resp.Diagnostics.HasError() {
					t.Fatalf("ModifyPlan() returned errors: %v", resp.Diagnostics)
				}
				return
			}
			if !resp.Diagnostics.HasError() {
				t.Fatalf("ModifyPlan() succeeded, want an error containing %q", tc.wantErr)
			}
			var details []string
			for _, d := range resp.Diagnostics.Errors() {
				details = append(details, d.Detail())
			}
			if got := strings.Join(details, "\n"); !strings.Contains(got, tc.wantErr) {
				t.Errorf("ModifyPlan() error = %q, want it to contain %q", got, tc.wantErr)
			}
		})
	}
}

// TestLocalResourceModifyPlanDecodeErrors checks that ModifyPlan stops with the framework's
// diagnostics when the state, plan or config can't be decoded into the model.
func TestLocalResourceModifyPlanDecodeErrors(t *testing.T) {
	notAnObject := tftypes.NewValue(tftypes.String, "not an object")
	testCases := []struct {
		name   string
		mutate func(req *resource.ModifyPlanRequest)
	}{
		{"state", func(req *resource.ModifyPlanRequest) { req.State.Raw = notAnObject }},
		{"plan", func(req *resource.ModifyPlanRequest) { req.Plan.Raw = notAnObject }},
		{"config", func(req *resource.ModifyPlanRequest) {
			// A config schema without hmac_secret_key makes reading the configured key fail.
			req.Config = tfsdk.Config{Schema: schema.Schema{}, Raw: tftypes.NewValue(tftypes.Object{}, map[string]tftypes.Value{})}
		}},
		{"config protected", func(req *resource.ModifyPlanRequest) {
			// A config schema with only an unknown hmac_secret_key makes reading protected fail.
			keyOnly := tftypes.Object{AttributeTypes: map[string]tftypes.Type{"hmac_secret_key": tftypes.String}}
			req.Config = tfsdk.Config{
				Schema: schema.Schema{Attributes: map[string]schema.Attribute{"hmac_secret_key": schema.StringAttribute{Optional: true}}},
				Raw:    tftypes.NewValue(keyOnly, map[string]tftypes.Value{"hmac_secret_key": tftypes.NewValue(tftypes.String, tftypes.UnknownValue)}),
			}
		}},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(hmacSecretKeyEnv, planTestKey)
			req := modifyPlanRequest(protectedAttrs(planTestID, nil), protectedAttrs(planTestID, ""), nil)
			tc.mutate(&req)
			resp := resource.ModifyPlanResponse{Plan: req.Plan}
			(&LocalResource{}).ModifyPlan(context.Background(), req, &resp)
			if !resp.Diagnostics.HasError() {
				t.Fatalf("ModifyPlan() succeeded with an undecodable %s", tc.name)
			}
		})
	}
}

// TestLocalResourceValidateConfig checks that a non-empty hmac_secret_key is rejected on an
// unprotected file, where Create would save an empty key and every later plan would replace the
// file, and that keys on protected files, empty keys and unknown values are accepted.
func TestLocalResourceValidateConfig(t *testing.T) {
	unprotected := func(extra map[string]any) map[string]any {
		attrs := map[string]any{"name": "unprotected.txt", "contents": "unprotected contents"}
		for k, v := range extra {
			attrs[k] = v
		}
		return attrs
	}
	testCases := []struct {
		name    string
		config  map[string]any
		wantErr bool
	}{
		{"key on an unprotected file", unprotected(map[string]any{"protected": false, "hmac_secret_key": planTestKey}), true},
		{"key with protected left unset", unprotected(map[string]any{"hmac_secret_key": planTestKey}), true},
		{"no key on an unprotected file", unprotected(map[string]any{"protected": false}), false},
		{"empty key on an unprotected file", unprotected(map[string]any{"protected": false, "hmac_secret_key": ""}), false},
		{"key on a protected file", protectedAttrs(planTestID, planTestKey), false},
		{"key known only at apply time", unprotected(map[string]any{"protected": false, "hmac_secret_key": unknown}), false},
		{"protected known only at apply time", unprotected(map[string]any{"protected": unknown, "hmac_secret_key": planTestKey}), false},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			req := resource.ValidateConfigRequest{
				Config: tfsdk.Config{Raw: planObject(tc.config), Schema: getLocalResourceSchema().Schema},
			}
			resp := resource.ValidateConfigResponse{}
			(&LocalResource{}).ValidateConfig(context.Background(), req, &resp)
			if got := resp.Diagnostics.HasError(); got != tc.wantErr {
				t.Fatalf("ValidateConfig() error = %v, want %v: %v", got, tc.wantErr, resp.Diagnostics)
			}
			if tc.wantErr {
				d := resp.Diagnostics.Errors()[0]
				withPath, ok := d.(diag.DiagnosticWithPath)
				if !ok || !withPath.Path().Equal(path.Root("hmac_secret_key")) {
					t.Errorf("error is not on hmac_secret_key: %v", d)
				}
				if !strings.Contains(d.Summary(), "Key set on an unprotected file") {
					t.Errorf("summary = %q", d.Summary())
				}
			}
		})
	}
	t.Run("undecodable config", func(t *testing.T) {
		req := resource.ValidateConfigRequest{
			Config: tfsdk.Config{Raw: tftypes.NewValue(tftypes.String, "not an object"), Schema: getLocalResourceSchema().Schema},
		}
		resp := resource.ValidateConfigResponse{}
		(&LocalResource{}).ValidateConfig(context.Background(), req, &resp)
		if !resp.Diagnostics.HasError() {
			t.Fatal("ValidateConfig() succeeded with an undecodable config")
		}
	})
}
