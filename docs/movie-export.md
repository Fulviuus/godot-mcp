# Rendering a short movie

Run godot_build first. Use a trusted Godot 4 project with Movie Maker, a graphics session, and FFmpeg with libx264 and AAC on PATH or an absolute GODOT_MCP_FFMPEG executable. No live bridge is required. The tool runs the game's code and uses its renderer and viewport. Odd dimensions are padded to even sizes.

1. Call godot_render_movie with `{"scene":"res://main.tscn","fps":24,"from_frame":12,"to_frame_exclusive":60}`. Optional project_root and version use the usual project settings.
2. Call the same tool with `{"action":"status","job_id":"<returned UUID>"}` or use action cancel. Use the same server process. Status reports the number of frame files during rendering, including preroll.
3. Copy the completed MP4 out of the temporary folder. Frames and WAV are intermediate files. The example simulates frames 0 through 59 and encodes frames 12 through 59 with audio trimmed to match.

One job runs at a time per process. The latest 32 statuses remain in memory. Jobs time out after five minutes and render up to 600 frames including preroll. Free space is estimated at 10 MiB per frame plus 512 MiB. High resolutions can require more space. Use a dedicated local server for trusted callers.

Set GODOT_RENDER_TEST_BIN to an absolute Godot executable path to run the graphics integration test with FFmpeg and ffprobe on PATH.

For offline use, set GODOT_BIN and supply a pinned version such as 4.8-stable to avoid the upstream latest-release lookup.
