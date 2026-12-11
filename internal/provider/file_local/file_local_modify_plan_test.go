package file_local

import (
	"context"
	"strings"
	"testing"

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

// withPermissions returns attrs with the permissions attribute set to perm.
func withPermissions(attrs map[string]any, perm string) map[string]any {
	attrs["permissions"] = perm
	return attrs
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
			req:     modifyPlanRequest(withPermissions(protectedAttrs(planTestID, nil), "0644"), withPermissions(protectedAttrs(planTestID, ""), "0644"), protectedAttrs(planTestID, "")),
			wantErr: "existing file's id can't be verified",
		},
		{
			name: "update verifies the existing file with the key saved in state",
			req:  modifyPlanRequest(protectedAttrs(planTestID, planTestKey), protectedAttrs(planTestID, planTestKey), protectedAttrs(planTestID, planTestKey)),
		},
		{
			// UseStateForUnknown plans the key saved in state, which Update uses too.
			name: "no-op after removing the key argument uses the key saved in state",
			req:  modifyPlanRequest(protectedAttrs(planTestID, nil), protectedAttrs(planTestID, planTestKey), protectedAttrs(planTestID, planTestKey)),
		},
		{
			name:    "no-op after removing the key argument with the wrong key saved in state",
			req:     modifyPlanRequest(protectedAttrs(planTestID, nil), protectedAttrs(planTestID, "the-wrong-key"), protectedAttrs(planTestID, planTestKey)),
			wantErr: "doesn't match our calculations",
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
			name:    "destroy with the wrong key in the environment",
			env:     "the-wrong-key",
			req:     modifyPlanRequest(nil, nil, protectedAttrs(planTestID, "")),
			wantErr: "doesn't match our calculations",
		},
		{
			name: "destroy an unprotected file without a key",
			req:  modifyPlanRequest(nil, nil, unprotected),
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
