import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captureFrames } from '../dist/tools/frame-preview.js';

test('preview rejects escaping or non-scene inputs before launching', async () => {
  await assert.rejects(captureFrames('unused', process.cwd(), '../bad.tscn', [0], 24), /escapes/);
  await assert.rejects(captureFrames('unused', process.cwd(), 'package.json', [0], 24), /Expected/);
});

test('Movie Maker captures chosen frames and removes preroll', { skip: !process.env.GODOT_RENDER_TEST_BIN }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'test preview-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'project.godot'), 'config_version=5\n[application]\nconfig/name="MCP-frame-preview-test"\n[display]\nwindow/size/viewport_width=320\nwindow/size/viewport_height=180\n');
  await fs.writeFile(path.join(root, 'main.tscn'), '[gd_scene format=3]\n[node name="Main" type="Node2D"]\n');
  const result = await captureFrames(process.env.GODOT_RENDER_TEST_BIN, root, 'main.tscn', [3, 1, 3], 24);
  const dir = path.dirname(result.files[0].file);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  assert.deepEqual(result.files.map(f => f.frame), [3, 1]);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['frame00000001.png', 'frame00000003.png']);
});
