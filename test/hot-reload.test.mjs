import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StdioClient } from './_client.mjs';

test('hot reload updates a live instance and rejects broken scripts', {
  skip: !process.env.GODOT_BIN && 'set GODOT_BIN to a local Godot 4 editor',
}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'godot reload '));
  const client = new StdioClient([], { GODOT_MCP_ADVANCED: '0' });
  const call = async (name, args = {}) => {
    const r = await client.callText(name, args);
    assert.ok(!r.isError, r.text);
    return r.text;
  };
  const script = path.join(root, 'main.gd');
  const source = n => 'extends Node\nvar count = 1\nfunc value(): return count + ' + n + '\n';
  const args = { scripts: ['res://main.gd'] };
  let running = false;
  try {
    await fs.writeFile(path.join(root, 'project.godot'),
      'config_version=5\n[application]\nconfig/name="Reload test"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n');
    await fs.writeFile(path.join(root, 'main.tscn'),
      '[gd_scene load_steps=2 format=3]\n[ext_resource type="Script" path="res://main.gd" id="1"]\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n');
    await fs.writeFile(script, source(10));
    await client.initialize();
    await call('godot_run', { project_root: root, live: true, headless: true });
    running = true;
    const value = () => call('godot_eval', { expression: 'scene.value()' });
    await call('godot_eval', { expression: 'scene.count = 7; return scene.count' });
    assert.equal((await value()).trim(), '17');
    await fs.writeFile(script, source(20));
    await call('godot_hot_reload', args);
    assert.equal((await value()).trim(), '27');
    await fs.writeFile(script, 'extends Node\nfunc broken(:\n');
    assert.ok((await client.callText('godot_hot_reload', args)).isError);
    assert.equal((await value()).trim(), '27');
    await fs.writeFile(script, source(30));
    await call('godot_hot_reload', args);
    assert.equal((await value()).trim(), '37');
    assert.ok((await client.callText('godot_hot_reload', { scripts: ['res://missing.gd'] })).isError);
  } finally {
    try {
      if (running) await call('godot_stop');
    } finally {
      client.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});
