# Previewing frames

Run godot_build on a trusted project first. Call godot_render_preview with `{"scene":"res://main.tscn","frames":[0,12,24],"fps":24}`. Optional project_root and version follow the build tools.

This starts the actual game using the project's display and renderer settings. A graphical session and Godot 4 Movie Maker are required. No live bridge or FFmpeg is needed. Fixed FPS controls simulation time, but random seeds, external inputs and wall clocks still affect results.

Up to twelve frames in the first 120 are supported. The tool renders from zero through the highest requested index, then retains just the requested PNGs in a new temporary directory. Allow disk space for the whole sequence. Copy results out before OS cleanup. The first frame is also returned inline up to 2 MiB. Rendering times out after two minutes.

Set GODOT_RENDER_TEST_BIN to an absolute Godot executable path to enable the graphical test.

For offline use, set GODOT_BIN and supply a pinned version such as 4.8-stable to avoid the upstream latest-release lookup.
