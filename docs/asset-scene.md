# Asset staging and scene checks

Use trusted Godot 4 projects only. Importing a project can run editor plugins and validation runs game code.

- Set GODOT_MCP_ASSET_ROOT to an absolute folder containing trusted source assets. Call godot_import_asset with `{"source":"models/boat.glb","asset_id":"boat"}`. The project receives res://import_boat/boat.glb. Existing directories are refused. Inspect the folder manually if the import fails.
- GLB and glTF 2 support embedded data and up to 32 adjacent BIN, PNG or JPEG files with simple filenames, 64 MiB total. No subdirectories in dependency URIs, URLs or parent traversal.
- Call godot_validate_scene with `{"scene":"res://main.tscn","scripts":["player.gd"],"frames":4}`. It imports resources, checks up to eight optional scripts and starts the scene headlessly for up to 120 frames with a 30-second runtime timeout. This catches startup errors, not visual regressions.

Both tools accept project_root and version like godot_build. Allow time for initial editor provisioning and project import.

For offline use, set GODOT_BIN and supply a pinned version such as 4.8-stable to avoid the upstream latest-release lookup.
