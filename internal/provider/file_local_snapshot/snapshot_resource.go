package file_local_snapshot

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/hashicorp/terraform-plugin-log/tflog"
	c "github.com/rancher/terraform-provider-file/internal/provider/file_client"
)

// The `var _` is a special Go construct that results in an unusable variable.
// The purpose of these lines is to make sure our LocalFileResource correctly implements the `resource.Resource“ interface.
// These will fail at compilation time if the implementation is not satisfied.
var _ resource.Resource = &LocalSnapshotResource{}
var _ resource.ResourceWithImportState = &LocalSnapshotResource{}

func NewLocalSnapshotResource() resource.Resource {
	return &LocalSnapshotResource{
		client: &c.OsFileClient{},
	}
}

type LocalSnapshotResource struct {
	client c.FileClient
}

// LocalSnapshotResourceModel describes the resource data model.
type LocalSnapshotResourceModel struct {
	ID            types.String `tfsdk:"id"`
	Name          types.String `tfsdk:"name"`
	Directory     types.String `tfsdk:"directory"`
	LocalSnapshot types.String `tfsdk:"snapshot"`
	UpdateTrigger types.String `tfsdk:"update_trigger"`
	Compress      types.Bool   `tfsdk:"compress"`
}

func (r *LocalSnapshotResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_local_snapshot" // file_local_snapshot
}

func (r *LocalSnapshotResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "File LocalSnapshot resource. \n" +
			"This resource saves some content in state and doesn't update it until the trigger argument changes. " +
			"The refresh phase doesn't update state, instead " +
			"the state can only change on create or update and only when the update_trigger argument changes.",

		Attributes: map[string]schema.Attribute{
			"name": schema.StringAttribute{
				MarkdownDescription: "Name of the file to save. Changing this forces recreate, moving the file isn't supported.",
				Required:            true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(), // the location of the file shouldn't change
				},
			},
			"directory": schema.StringAttribute{
				MarkdownDescription: "Path of the file to save. Changing this forces recreate, moving the file isn't supported.",
				Optional:            true,
				Computed:            true, // whenever an argument has a default value it should have Computed: true
				Default:             stringdefault.StaticString("."),
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(), // the location of the file shouldn't change
				},
			},
			"update_trigger": schema.StringAttribute{
				MarkdownDescription: "When this argument changes the snapshot will be updated.",
				Required:            true,
			},
			"compress": schema.BoolAttribute{
				MarkdownDescription: "Whether the provider should compress the contents and snapshot or not. Defaults to 'false'. " +
					"When set to 'true' the provider will compress the contents and snapshot attributes using the gzip compression algorithm. " +
					"Changing this attribute forces recreate, compressing snapshots which are already saved in state isn't supported. " +
					"Warning! To prevent memory errors the provider generates temporary files to facilitate encoding and compression.",
				Optional: true,
				Computed: true,
				Default:  booldefault.StaticBool(false),
				PlanModifiers: []planmodifier.Bool{
					boolplanmodifier.RequiresReplace(), // compressing files which were previously uncompressed isn't supported
				},
			},
			"snapshot": schema.StringAttribute{
				MarkdownDescription: "Base64 encoded contents of the file specified in the name and directory fields. " +
					"This data will be added on create and only updated when the update_trigger field changes. " +
					"Warning! To prevent memory errors the provider generates temporary files to facilitate encoding and compression.",
				Computed:  true,
				Sensitive: true,
			},
			"id": schema.StringAttribute{
				MarkdownDescription: "Unique identifier for the resource. The SHA256 hash of the contents that were base64 encoded (the compressed contents when compress is 'true').",
				Computed:            true,
			},
		},
	}
}

func (r *LocalSnapshotResource) Configure(_ context.Context, req resource.ConfigureRequest, _ *resource.ConfigureResponse) {
	// Prevent panic if the provider has not been configured.
	// This only configures the provider, so anything here must be available in the provider package to configure.
	// If you want to configure a client, do that in the Create/Read/Update/Delete functions.
	if req.ProviderData == nil {
		return
	}
}

// We should:
// - generate reality and state to match plan in the Create function
// - update state to match reality in the Read function
// - update reality and state to match plan in the Update function (don't compare old state, just override)
// - destroy reality in the Destroy function (state is handled automatically)

func (r *LocalSnapshotResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	tflog.Debug(ctx, fmt.Sprintf("Create Request Object: %+v", req))

	var plan LocalSnapshotResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	encodedContents, hash, err := r.takeSnapshot(plan.Directory.ValueString(), plan.Name.ValueString(), plan.Compress.ValueBool())
	if err != nil {
		resp.Diagnostics.AddError("Error creating snapshot: ", err.Error())
		return
	}
	plan.LocalSnapshot = types.StringValue(encodedContents)
	plan.ID = types.StringValue(hash)

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
	tflog.Debug(ctx, fmt.Sprintf("Create Response Object: %+v", *resp))
}

// Names of the intermediate files in the snapshot's temporary directory. They're fixed rather than
// derived from the configured name, so a name such as "../x" can't place a file outside the directory.
const (
	stagedSource     = "source"
	stagedCompressed = "compressed"
	stagedEncoded    = "encoded"
)

// takeSnapshot copies the file into a private temporary directory, optionally compresses it, and
// returns the base64 encoded contents and the id (the SHA256 hash of the file that was encoded).
// All intermediate files live in the temporary directory, so the source directory is never touched
// and concurrent snapshots of the same file can't collide.
func (r *LocalSnapshotResource) takeSnapshot(directory string, name string, compress bool) (encoded string, id string, err error) {
	// MkdirTemp creates a uniquely named directory that only the current user can access (0700),
	// so other local users can't read the staged copy of the file.
	tempDir, err := os.MkdirTemp("", "terraform-provider-file-snapshot-")
	if err != nil {
		return "", "", fmt.Errorf("creating temporary directory: %w", err)
	}
	defer func() {
		// The staged files hold the snapshot's contents, so a failed cleanup is an error,
		// unless an earlier error is already being returned.
		if rmErr := os.RemoveAll(tempDir); rmErr != nil && err == nil {
			encoded, id, err = "", "", fmt.Errorf("removing temporary directory: %w", rmErr)
		}
	}()

	// copy the file to a temporary directory to prevent issues with encoding and compressing large files
	if err = r.client.Copy(filepath.Join(directory, name), filepath.Join(tempDir, stagedSource)); err != nil {
		return "", "", fmt.Errorf("copying file to temporary directory: %w", err)
	}

	snapshotName := stagedSource
	if compress {
		if err = r.client.Compress(tempDir, stagedSource, stagedCompressed); err != nil {
			return "", "", fmt.Errorf("compressing file: %w", err)
		}
		snapshotName = stagedCompressed
	}

	if err = r.client.Encode(tempDir, snapshotName, stagedEncoded); err != nil {
		return "", "", fmt.Errorf("encoding file: %w", err)
	}
	_, encoded, err = r.client.Read(tempDir, stagedEncoded)
	if err != nil {
		return "", "", fmt.Errorf("reading encoded file: %w", err)
	}

	id, err = r.client.Hash(tempDir, snapshotName)
	if err != nil {
		return "", "", fmt.Errorf("hashing file: %w", err)
	}
	return encoded, id, nil
}

func (r *LocalSnapshotResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	tflog.Debug(ctx, fmt.Sprintf("Read Request Object: %+v", req))

	var state LocalSnapshotResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	// read is a no-op

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	tflog.Debug(ctx, fmt.Sprintf("Read Response Object: %+v", *resp))
}

// a difference between the plan and the state has been found.
// we want to update reality and state to match the plan.
// our snapshot will only update if the update trigger has changed.
func (r *LocalSnapshotResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	tflog.Debug(ctx, fmt.Sprintf("Update Request Object: %+v", req))

	var plan LocalSnapshotResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	pName := plan.Name.ValueString()
	pDir := plan.Directory.ValueString()
	pUpdateTrigger := plan.UpdateTrigger.ValueString()

	var state LocalSnapshotResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	sUpdateTrigger := state.UpdateTrigger.ValueString()
	sLocalSnapshot := state.LocalSnapshot.ValueString()
	sCompress := state.Compress.ValueBool()
	sID := state.ID.ValueString()

	if pUpdateTrigger != sUpdateTrigger {
		tflog.Debug(ctx, fmt.Sprintf("Update trigger has changed from %s to %s, updating snapshot.", sUpdateTrigger, pUpdateTrigger))

		encodedContents, hash, err := r.takeSnapshot(pDir, pName, sCompress)
		if err != nil {
			resp.Diagnostics.AddError("Error updating snapshot: ", err.Error())
			return
		}
		plan.LocalSnapshot = types.StringValue(encodedContents)
		plan.ID = types.StringValue(hash)
	} else {
		tflog.Debug(ctx, fmt.Sprintf("Update trigger hasn't changed, keeping previous snapshot (%s).", sLocalSnapshot))
		plan.LocalSnapshot = types.StringValue(sLocalSnapshot)
		plan.ID = types.StringValue(sID)
	}

	tflog.Debug(ctx, fmt.Sprintf("Setting state to this plan: \n%+v", &plan))
	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
	tflog.Debug(ctx, fmt.Sprintf("Update Response Object: %+v", *resp))
}

func (r *LocalSnapshotResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	tflog.Debug(ctx, fmt.Sprintf("Delete Request Object: %+v", req))

	// delete is a no-op

	tflog.Debug(ctx, fmt.Sprintf("Delete Response Object: %+v", *resp))
}

// ImportState takes a new uncompressed snapshot of the file at the import id, "<directory>/<name>".
// The update_trigger argument can't be imported, so the first apply after the import updates the snapshot
// (or replaces it when the configuration compresses it).
func (r *LocalSnapshotResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	if req.ID == "" || strings.HasSuffix(req.ID, "/") || strings.HasSuffix(req.ID, string(os.PathSeparator)) {
		resp.Diagnostics.AddError("Error importing snapshot: ",
			fmt.Sprintf("invalid import id %q, the import id is the path to the file in the format <directory>/<name>", req.ID))
		return
	}
	directory, name := filepath.Dir(req.ID), filepath.Base(req.ID)
	encodedContents, hash, err := r.takeSnapshot(directory, name, false)
	if err != nil {
		resp.Diagnostics.AddError("Error importing snapshot: ",
			fmt.Sprintf("can't snapshot %q, the import id is the path to the file in the format <directory>/<name>: %s", req.ID, err))
		return
	}
	state := LocalSnapshotResourceModel{
		ID:            types.StringValue(hash),
		Name:          types.StringValue(name),
		Directory:     types.StringValue(directory),
		LocalSnapshot: types.StringValue(encodedContents),
		UpdateTrigger: types.StringNull(),
		Compress:      types.BoolValue(false),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}
