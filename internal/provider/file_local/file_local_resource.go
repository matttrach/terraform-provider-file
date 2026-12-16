// SPDX-License-Identifier: MPL-2.0

package file_local

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/boolvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/hashicorp/terraform-plugin-log/tflog"
	c "github.com/rancher/terraform-provider-file/internal/provider/file_client"
)

// The `var _` is a special Go construct that results in an unusable variable.
// The purpose of these lines is to make sure our LocalFileResource correctly implements the `resource.Resource“ interface.
// These will fail at compilation time if the implementation is not satisfied.
var _ resource.Resource = &LocalResource{}
var _ resource.ResourceWithImportState = &LocalResource{}
var _ resource.ResourceWithModifyPlan = &LocalResource{}
var _ resource.ResourceWithValidateConfig = &LocalResource{}

const unprotectedHmacSecret = "this-is-the-hmac-secret-key-that-will-be-used-to-calculate-the-hash-of-unprotected-files"

// hmacSecretKeyEnv is the environment variable holding the key for protected files.
const hmacSecretKeyEnv = "TF_FILE_HMAC_SECRET_KEY" //nolint:gosec // G101: the name of an environment variable, not a credential.

func NewLocalResource() resource.Resource {
	return &LocalResource{
		client: &c.OsFileClient{},
	}
}

type LocalResource struct {
	client c.FileClient
}

// LocalResourceModel describes the resource data model.
type LocalResourceModel struct {
	ID            types.String `tfsdk:"id"`
	Name          types.String `tfsdk:"name"`
	Contents      types.String `tfsdk:"contents"`
	Directory     types.String `tfsdk:"directory"`
	Permissions   types.String `tfsdk:"permissions"`
	HmacSecretKey types.String `tfsdk:"hmac_secret_key"`
	Protected     types.Bool   `tfsdk:"protected"`
}

func (r *LocalResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_local" // file_local resource
}

func (r *LocalResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "Local File resource",

		Attributes: map[string]schema.Attribute{
			"name": schema.StringAttribute{
				MarkdownDescription: "File name, required.",
				Required:            true,
			},
			"contents": schema.StringAttribute{
				MarkdownDescription: "File contents, required.",
				Required:            true,
				Sensitive:           true,
			},
			"directory": schema.StringAttribute{
				MarkdownDescription: "The directory where the file will be placed, defaults to the current working directory.",
				Optional:            true,
				Computed:            true, // whenever an argument has a default value it should have Computed: true
				Default:             stringdefault.StaticString("."),
			},
			"permissions": schema.StringAttribute{
				MarkdownDescription: "The file permissions to assign to the file, defaults to '0600'.",
				Optional:            true,
				Computed:            true,
				Default:             stringdefault.StaticString("0600"),
			},
			"hmac_secret_key": schema.StringAttribute{
				MarkdownDescription: "A string used to generate the file identifier, " +
					"you can pass this value in the environment variable `TF_FILE_HMAC_SECRET_KEY`. " +
					"The provider will use a hard coded value as the secret key for unprotected files. " +
					"As this is used to calculate the id of the file, it can't be updated, any change will force a recreate. " +
					"The key saved in state never authorizes a change: removing this argument doesn't let anyone change the file. " +
					"Terraform sends no configuration when it destroys a resource, so destroying or replacing a protected file " +
					"(including rotating its key or unprotecting it) needs the existing file's key in the `TF_FILE_HMAC_SECRET_KEY` environment variable. " +
					"To rotate the key in one apply, set the old key in the environment variable and the new key in this argument. " +
					"Leave it unset or empty when 'protected' is false: a key on an unprotected file is rejected when the configuration is validated, or when the plan is made if the key is only known at apply time. " +
					"When this is set, replacing an existing file also needs 'protected' to be known when the plan is made.",
				Optional:  true,
				Computed:  true,
				Sensitive: true,
				// This is for arguments that may be calculated by the provider if left empty.
				// It tells the Plan that this argument, if unspecified, can eventually be whatever is in state.
				// Modifying this is not possible as it is used to calculate the id of the file, update forces recreate.
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
					stringplanmodifier.RequiresReplace(),
				},
			},
			"id": schema.StringAttribute{
				MarkdownDescription: "Identifier derived from sha256+HMAC hash of file contents. " +
					"When setting 'protected' to true this argument is required. " +
					"However, when 'protected' is false then this should be left empty (computed by the provider).",
				Optional: true,
				Computed: true,
			},
			"protected": schema.BoolAttribute{
				MarkdownDescription: "Whether or not to fail update or create if the calculated id doesn't match the given id. " +
					"When this is true, the 'id' field is required and must match what we calculate as the hash at both create and update times. " +
					"If the 'id' configured doesn't match what we calculate then the provider will error rather than updating or creating the file. " +
					"When setting this to true, you will need to either set the `TF_FILE_HMAC_SECRET_KEY` environment variable or set the hmac_secret_key argument. " +
					"Without the key that verifies the id, plans and applies that create, change or destroy the file fail; " +
					"plans that leave the file unchanged don't need the key. " +
					"Only a key you supply verifies the id, never the key saved in state, " +
					"and destroying the file needs the key in the `TF_FILE_HMAC_SECRET_KEY` environment variable.",
				Optional: true,
				Computed: true,
				// This tells Terraform that if this argument is changed, then we need to recreate the resource rather than updating it.
				// This means that if this argument is altered in the config then it won't make it to the update function.
				// So the plan's Protected argument must equal the state's
				PlanModifiers: []planmodifier.Bool{
					boolplanmodifier.RequiresReplace(),
				},
				Validators: []validator.Bool{
					// This tells Terraform that if this argument is set in the plan, you must also set the 'id' argument.
					boolvalidator.AlsoRequires(path.Expressions{
						path.MatchRoot("id"),
					}...),
				},
				Default: booldefault.StaticBool(false),
			},
		},
	}
}

// ValidateConfig rejects a hmac_secret_key on an unprotected file. Unprotected files use the hard
// coded key, so Create and Update save an empty key; a configured key would then differ from the
// plan (Terraform reports an inconsistent result) and, as the key forces a replacement, every later
// plan would replace the file again. Unprotecting a file therefore also means removing the argument.
// Values that are only known at apply time are not checked here: ModifyPlan rejects a key that is
// only known at apply time on an unprotected file, and a key with a protected value that is only
// known at apply time when an existing file would be replaced. Create and Update check again
// before they change anything.
func (r *LocalResource) ValidateConfig(ctx context.Context, req resource.ValidateConfigRequest, resp *resource.ValidateConfigResponse) {
	var config LocalResourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(unprotectedKeyDiagnostics(config.Protected, config.HmacSecretKey)...)
}

// unprotectedKeyDiagnostics returns an error on hmac_secret_key when a non-empty key is configured
// for a file that isn't protected (protected false or unset). Unknown values pass.
func unprotectedKeyDiagnostics(protected types.Bool, configuredKey types.String) diag.Diagnostics {
	var diags diag.Diagnostics
	if configuredKey.IsUnknown() || configuredKey.ValueString() == "" {
		return diags
	}
	if protected.IsUnknown() || protected.ValueBool() {
		return diags
	}
	diags.AddAttributeError(
		path.Root("hmac_secret_key"),
		"Key set on an unprotected file",
		"hmac_secret_key is only used when protected is true. Remove it, or set protected to true and configure the id.",
	)
	return diags
}

// Configure the provider for the resource if necessary.
func (r *LocalResource) Configure(_ context.Context, req resource.ConfigureRequest, _ *resource.ConfigureResponse) {
	// Prevent panic if the provider has not been configured.
	if req.ProviderData == nil {
		return
	}
}

// ModifyPlan fails the plan for a protected file that is created, changed or destroyed unless a
// secret key supplied by the person running Terraform, from the hmac_secret_key argument or the
// TF_FILE_HMAC_SECRET_KEY environment variable, verifies its id.
// The key saved in state never authorizes a change: anyone who can edit the configuration could
// otherwise remove the argument and change the file with the saved key.
// A plan that leaves the file unchanged needs no key, so that only the people who change a protected
// file need its key (least privilege).
// The prior state is verified so that a protected file can't be changed or destroyed without the key,
// and the planned values are verified so that a protected file can't be created or rewritten without it.
// Terraform sends no configuration for a destroy, so destroying or replacing a protected file needs
// the key in the environment variable. Rotating a key works in one apply with the old key in the
// environment variable and the new key in the argument.
// Create, Update and Delete repeat these checks at apply time.
// It also rejects what ValidateConfig can't check because a value is only known at apply time: a
// key on an unprotected file, and a key with a protected value that is only known at apply time
// when an existing file would be replaced. The key and protected force a replacement, so Create
// would reject them only after the old file was destroyed.
func (r *LocalResource) ModifyPlan(ctx context.Context, req resource.ModifyPlanRequest, resp *resource.ModifyPlanResponse) {
	if !req.State.Raw.IsNull() && req.Plan.Raw.Equal(req.State.Raw) {
		return // no changes to the file
	}
	// A configured key that is only known at apply time leaves the planned key unknown,
	// so check the config to tell it apart from an argument that isn't configured.
	configuredKey, diags := configuredSecretKey(ctx, req.Config)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	if configuredKey.IsUnknown() || configuredKey.ValueString() != "" {
		// The key and protected both force a replacement, so if Create rejected a key on an
		// unprotected file the old file would already be destroyed: reject it now. Unchanged plans
		// returned above, so this only fails plans that change the file.
		var protected types.Bool
		resp.Diagnostics.Append(req.Config.GetAttribute(ctx, path.Root("protected"), &protected)...)
		if resp.Diagnostics.HasError() {
			return
		}
		if protected.IsUnknown() && !req.State.Raw.IsNull() {
			// ValidateConfig skips an unknown protected, and if it resolved to false Create would
			// reject the key after the replacement destroyed the existing file. Creating a file
			// without state destroys nothing, so Create can still check it then.
			resp.Diagnostics.AddAttributeError(
				path.Root("protected"),
				"Protected only known at apply time",
				"protected is only known at apply time, so it can't be checked against hmac_secret_key before "+
					"the replacement destroys the existing file. Set protected to a value that is known at plan time.",
			)
			return
		}
		if configuredKey.IsUnknown() && !protected.IsUnknown() && !protected.ValueBool() {
			resp.Diagnostics.AddAttributeError(
				path.Root("hmac_secret_key"),
				"Key set on an unprotected file",
				"hmac_secret_key is only used when protected is true, and this key is only known at apply time, "+
					"so it can't be checked to be empty. Remove it, or set protected to true and configure the id.",
			)
			return
		}
	}
	if configuredKey.IsUnknown() {
		// Create, Update and Delete verify the ids with the key once it is known.
		return
	}
	if !req.State.Raw.IsNull() {
		var state LocalResourceModel
		resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
		if resp.Diagnostics.HasError() {
			return
		}
		if state.Protected.ValueBool() {
			if err := verifyExisting(state.ID.ValueString(), state.Contents.ValueString(), suppliedKeys(configuredKey)); err != nil {
				resp.Diagnostics.AddError("Protected file can't be verified: ", "The existing file's id can't be verified: "+err.Error())
				return
			}
		}
	}

	if req.Plan.Raw.IsNull() {
		return // destroy
	}
	var plan LocalResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if !plan.Protected.ValueBool() {
		return
	}
	if plan.ID.IsUnknown() || plan.Contents.IsUnknown() {
		// Values that are only known at apply time are verified by Create and Update.
		return
	}
	// Use the configured key, as Create and Update do, not the planned key: when the argument is
	// removed the planned key is the key saved in state, which never authorizes a change.
	key := secretKey(configuredKey)
	if err := validateProtected(true, plan.ID.ValueString(), key, plan.Contents.ValueString()); err != nil {
		resp.Diagnostics.AddError("Protected file can't be verified: ", err.Error())
	}
}

// configuredSecretKey returns the hmac_secret_key argument from the configuration,
// or a null value when there is no configuration (Terraform sends none for a destroy).
func configuredSecretKey(ctx context.Context, config tfsdk.Config) (types.String, diag.Diagnostics) {
	if config.Raw.IsNull() {
		return types.StringNull(), nil
	}
	var key types.String
	diags := config.GetAttribute(ctx, path.Root("hmac_secret_key"), &key)
	return key, diags
}

// secretKey returns the configured key, falling back to the TF_FILE_HMAC_SECRET_KEY environment variable.
func secretKey(configured types.String) string {
	if key := configured.ValueString(); key != "" {
		return key
	}
	return os.Getenv(hmacSecretKeyEnv)
}

// suppliedKeys returns the keys supplied by the person running Terraform: the configured key and
// the TF_FILE_HMAC_SECRET_KEY environment variable. The key saved in state is never one of them.
func suppliedKeys(configured types.String) []string {
	var keys []string
	if key := configured.ValueString(); key != "" {
		keys = append(keys, key)
	}
	if key := os.Getenv(hmacSecretKeyEnv); key != "" && (len(keys) == 0 || keys[0] != key) {
		keys = append(keys, key)
	}
	return keys
}

// verifyExisting checks that one of the supplied keys verifies the id of an existing protected file.
// Accepting either key lets a key be rotated in one apply: the old key in the environment variable
// verifies the existing file, and the new key in the argument verifies the planned file.
func verifyExisting(id string, contents string, keys []string) error {
	if len(keys) == 0 {
		return validateProtected(true, id, "", contents)
	}
	var err error
	for _, key := range keys {
		if err = validateProtected(true, id, key, contents); err == nil {
			return nil
		}
	}
	return err
}

// verifiedKey returns the first non-empty key that calculates the id from the contents,
// or an empty string when none of them do.
func verifiedKey(id string, contents string, keys ...string) string {
	for _, key := range keys {
		if key != "" && validateProtected(true, id, key, contents) == nil {
			return key
		}
	}
	return ""
}

// We should:
// - generate reality and state in the Create function
// - update state to match reality in the Read function
// - update state to config and update reality to config in the Update function by looking for differences in the state and the config (trust read to collect reality)
// - destroy reality and state in the Destroy function

func (r *LocalResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	tflog.Debug(ctx, fmt.Sprintf("Request Object: %#v", req))
	var err error

	var plan LocalResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	id := plan.ID.ValueString()
	name := plan.Name.ValueString()
	directory := plan.Directory.ValueString()
	contents := plan.Contents.ValueString()
	permString := plan.Permissions.ValueString()
	protected := plan.Protected.ValueBool()

	// Verify with the configured key, not the planned key, so that the key saved in state never
	// authorizes a change (see ModifyPlan).
	configuredKey, diags := configuredSecretKey(ctx, req.Config)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	// A key or protected known only at apply time skipped ValidateConfig, and ModifyPlan rejects
	// them when the old file would be destroyed first; check again now that they are known, before
	// writing anything.
	// An unset protected is planned unknown (it is computed), and Create treats it as false.
	resp.Diagnostics.Append(unprotectedKeyDiagnostics(types.BoolValue(protected), configuredKey)...)
	if resp.Diagnostics.HasError() {
		return
	}
	key := configuredKey.ValueString()
	if key == "" {
		key = os.Getenv(hmacSecretKeyEnv)
		if plan.HmacSecretKey.IsUnknown() {
			// the key isn't configured, so we want to keep the secret key empty in state
			plan.HmacSecretKey = types.StringValue("")
		}
	}
	if protected {
		err := validateProtected(protected, id, key, contents)
		if err != nil {
			resp.Diagnostics.AddError("Error creating file: ", err.Error())
			return
		} // at this point we have an id, key, contents, protected is true, and our calculated id matches what was provided
	} else {
		id, err = calculateID(contents, unprotectedHmacSecret)
		if err != nil {
			resp.Diagnostics.AddError("Error creating file: ", "Problem calculating id from hard coded key: "+err.Error())
			return
		}
		plan.ID = types.StringValue(id)
		// the file isn't protected so we want the key to be an empty string in state
		plan.HmacSecretKey = types.StringValue("")
	}

	tflog.Debug(ctx, fmt.Sprintf("Client: #%v", r.client))

	if err = r.client.Create(directory, name, contents, permString); err != nil {
		resp.Diagnostics.AddError("Error creating file: ", err.Error())
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
	tflog.Debug(ctx, fmt.Sprintf("Response Object: %#v", *resp))
}

// Read runs at refresh time, which happens before all other functions and every time a function would be called.
// Read also runs when no other functions would be called.
// After Read, if the contents of the state don't match the contents of the plan, then the resource will be reconciled.
// We want to update the state to match reality so that differences can be detected.
func (r *LocalResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	tflog.Debug(ctx, fmt.Sprintf("Request Object: %#v", req))

	var state LocalResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	sName := state.Name.ValueString()
	sDirectory := state.Directory.ValueString()
	sContents := state.Contents.ValueString()
	sPerm := state.Permissions.ValueString()

	// If Possible, we should avoid reading the file into memory

	// The "real" (non-calculated) parts of the file are the path, the contents, and the mode

	// If the file doesn't exist at the path, then we need to (re)create it
	perm, contents, err := r.client.Read(sDirectory, sName)
	if err != nil && err.Error() == "file not found" {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Error reading file: ", err.Error())
		return
	}

	if contents != sContents {
		// State should reflect reality, so the contents and the id follow the file, using the same key that Create
		// and Update use.
		key := unprotectedHmacSecret
		if state.Protected.ValueBool() {
			// Only a key that verifies the prior id moves the id to the new contents. Otherwise a wrong key
			// in the environment would recalculate the id, and then verify that id in ModifyPlan.
			key = verifiedKey(state.ID.ValueString(), sContents, state.HmacSecretKey.ValueString(), os.Getenv(hmacSecretKeyEnv))
			if key == "" {
				// Without a verified key, saving the new contents with the prior id would leave an id that no key
				// can ever verify against them, so the file could never be changed or destroyed again. Failing
				// keeps the prior contents and id in state, and a refresh with the key moves both.
				resp.Diagnostics.AddError(
					"Error reading file: ",
					fmt.Sprintf("the protected file %s changed outside Terraform, and no key verifies its id. "+
						"Set %s to the file's key and run again; until then the state keeps the prior contents and id.",
						filepath.Join(sDirectory, sName), hmacSecretKeyEnv),
				)
				return
			}
		}
		id, err := calculateID(contents, key)
		if err != nil {
			resp.Diagnostics.AddError("Error reading file: ", "Problem calculating id from key: "+err.Error())
			return
		}
		state.Contents = types.StringValue(contents)
		state.ID = types.StringValue(id)
	}

	if perm != sPerm {
		// update the state with the actual mode
		state.Permissions = types.StringValue(perm)
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	tflog.Debug(ctx, fmt.Sprintf("Response Object: %#v", *resp))
}

// For now, we are assuming Terraform has complete control over the file
// This means we don't need know anything about the actual file for updates, we just change the file if the plan doesn't match the state.
// The plan has the authority here, state and reality needs to match the plan.
func (r *LocalResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	tflog.Debug(ctx, fmt.Sprintf("Request Object: %#v", req))

	var config LocalResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	cID := config.ID.ValueString()
	cName := config.Name.ValueString()
	cContents := config.Contents.ValueString()
	cDirectory := config.Directory.ValueString()
	cPerm := config.Permissions.ValueString()
	cProtected := config.Protected.ValueBool()

	// Verify with the keys supplied by the person running Terraform, never the key saved in state:
	// when the argument is removed the planned key is the saved key (see ModifyPlan).
	configuredKey, diags := configuredSecretKey(ctx, req.Config)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	// A key known only at apply time skipped ValidateConfig, and ModifyPlan rejects it on an
	// unprotected file; check again now that it is known, before changing anything.
	resp.Diagnostics.Append(unprotectedKeyDiagnostics(config.Protected, configuredKey)...)
	if resp.Diagnostics.HasError() {
		return
	}
	cKey := secretKey(configuredKey)
	if cProtected {
		// this only validates that the key given was correctly used to generate the id, it doesn't actually protect the file
		err := validateProtected(cProtected, cID, cKey, cContents)
		if err != nil {
			resp.Diagnostics.AddError("Error updating file: ", err.Error())
			return
		}
	} else {
		id, err := calculateID(cContents, unprotectedHmacSecret)
		if err != nil {
			resp.Diagnostics.AddError("Error updating file: ", "Problem calculating id from hard coded key: "+err.Error())
			return
		}
		config.ID = types.StringValue(id)
		config.HmacSecretKey = types.StringValue("")
	}

	// Read updates state with reality, so state = reality
	var reality LocalResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &reality)...)
	if resp.Diagnostics.HasError() {
		return
	}

	rID := reality.ID.ValueString()
	rName := reality.Name.ValueString()
	rContents := reality.Contents.ValueString()
	rDirectory := reality.Directory.ValueString()
	rProtected := reality.Protected.ValueBool()

	if rProtected {
		// this validates that a supplied key can calculate the previous id
		err := verifyExisting(rID, rContents, suppliedKeys(configuredKey))
		if err != nil {
			resp.Diagnostics.AddError("Error updating file: ", err.Error())
			return
		}
	} else {
		_, err := calculateID(rContents, unprotectedHmacSecret)
		if err != nil {
			resp.Diagnostics.AddError("Error updating file: ", "Problem calculating id from hard coded key: "+err.Error())
			return
		}
	}

	err := r.client.Update(rDirectory, rName, cDirectory, cName, cContents, cPerm)
	if err != nil {
		resp.Diagnostics.AddError("Error updating file: ", err.Error())
		return
	}

	// the path, mode, and contents are all of the "real" parts of the file
	// the id is calculated from the secret key and contents,
	//   so if the config's id is correct, then its key is correct
	//   and there isn't anything to change in reality

	resp.Diagnostics.Append(resp.State.Set(ctx, &config)...)
	tflog.Debug(ctx, fmt.Sprintf("Response Object: %#v", *resp))
}

func (r *LocalResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	tflog.Debug(ctx, fmt.Sprintf("Request Object: %#v", req))

	var state LocalResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	name := state.Name.ValueString()
	directory := state.Directory.ValueString()

	protected := state.Protected.ValueBool()
	id := state.ID.ValueString()
	contents := state.Contents.ValueString()

	// we need to validate the id before we can delete a protected file
	// Terraform sends no configuration for a destroy, so only the environment variable supplies a key;
	// the key saved in state never authorizes a change.
	if protected {
		err := verifyExisting(id, contents, suppliedKeys(types.StringNull()))
		if err != nil {
			resp.Diagnostics.AddError("Error deleting file: ", err.Error())
			return
		}
	}

	if err := r.client.Delete(directory, name); err != nil {
		resp.Diagnostics.AddError("Failed to delete file: ", err.Error())
		return
	}

	tflog.Debug(ctx, fmt.Sprintf("Response Object: %#v", *resp))
}

// ImportState imports an existing file by its path, "<directory>/<name>".
// The file is imported as an unprotected file, so a configuration that protects it plans a replacement,
// which needs the key that verifies its id.
func (r *LocalResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	directory, name, err := splitImportID(req.ID)
	if err != nil {
		resp.Diagnostics.AddError("Error importing file: ", err.Error())
		return
	}
	perm, contents, err := r.client.Read(directory, name)
	if err != nil && err.Error() == "file not found" {
		resp.Diagnostics.AddError("Error importing file: ",
			fmt.Sprintf("no file found at %q, the import id is the path to the file in the format <directory>/<name>", req.ID))
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Error importing file: ", err.Error())
		return
	}
	// calculateID only returns the error of writing to an HMAC hash, which never fails.
	id, _ := calculateID(contents, unprotectedHmacSecret)
	state := LocalResourceModel{
		ID:            types.StringValue(id),
		Name:          types.StringValue(name),
		Directory:     types.StringValue(directory),
		Contents:      types.StringValue(contents),
		Permissions:   types.StringValue(perm),
		HmacSecretKey: types.StringValue(""),
		Protected:     types.BoolValue(false),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

// splitImportID splits an import id in the format "<directory>/<name>" into its directory and name.
func splitImportID(id string) (string, string, error) {
	if id == "" || strings.HasSuffix(id, "/") || strings.HasSuffix(id, string(os.PathSeparator)) {
		return "", "", fmt.Errorf("invalid import id %q, the import id is the path to the file in the format <directory>/<name>", id)
	}
	return filepath.Dir(id), filepath.Base(id), nil
}

// **** Internal Functions **** //

// generates an HMAC-SHA256 hash of a file or a string using a secret key.
func calculateID(contents string, hmacSecretKey string) (string, error) {
	// If possible, we should avoid reading the file into memory

	reader := strings.NewReader(contents)
	hasher := hmac.New(sha256.New, []byte(hmacSecretKey))
	// Copy the contents to the hasher without reading it into memory.
	if _, err := io.Copy(hasher, reader); err != nil {
		return "", fmt.Errorf("failed to copy file content to hmac hasher: %w", err)
	}
	hmacHash := hex.EncodeToString(hasher.Sum(nil))
	return hmacHash, nil
}

func validateProtected(protected bool, id string, hmacSecretKey string, contents string) error {
	if !protected && id != "" {
		return fmt.Errorf("protected is false, but an id was provided. Either set 'protected' to 'true', or remove 'id' from configuration")
	}
	if protected && id == "" {
		return fmt.Errorf("protected is true, but no id was provided, please provide an 'id' when setting file to protected")
	}
	key := hmacSecretKey
	if protected && key == "" {
		return fmt.Errorf(
			"protected is true, but no hmac secret key was provided, " +
				"please provide 'hmac_secret_key' argument or set the TF_FILE_HMAC_SECRET_KEY environment variable when setting file to protected",
		)
	}
	if !protected && hmacSecretKey != "" {
		// This error is because we will be ignoring the key if the file isn't protected
		// It would be pretty confusing to the user to see a hmac_secret_key that isn't being used to calculate the id.
		// We use hmacSecretKey here rather than 'key' because it is less confusing to the user for us to ignore the environment variable.
		return fmt.Errorf(
			"protected is false, but a hmac_secret_key was provided, " +
				"either set 'protected' to true or don't provide an hmac secret",
		)
	}
	// if 'protected' is true, then we have an hmac secret 'key' and the user provided an 'id'
	if protected {
		calculatedID, err := calculateID(contents, key)
		if err != nil {
			return fmt.Errorf("problem calculating id from configuration: %s", err.Error())
		}
		if id != calculatedID {
			return fmt.Errorf(
				"protected is true and a key and id were provided, but the id provided doesn't match our calculations. " +
					"Please try recalculating your id using a sha256 bit algorithm with the hmac secret key you provided. " +
					"Here is a bash line that should be equivalent: `openssl dgst -sha256 -hmac \"$TF_FILE_HMAC_SECRET_KEY\" \"$FILE_PATH\" | awk '{print $2}'`. " +
					"Please make sure your `TF_FILE_HMAC_SECRET_KEY` environment variable is correct if that is how you configured the key",
			)
		} // at this point we have an id, key, contents, protected is true, and our calculated id matches what was provided
	}
	return nil
}
