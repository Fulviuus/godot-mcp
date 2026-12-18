import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { startMovie, movieStatus, stopMovies } from '../dist/tools/movie-export.js';

test('rejects bad ranges, escaping paths and unknown jobs', async () => {
  await assert.rejects(startMovie('unused', process.cwd(), 'scene.tscn', 24, 5, 5), /from_frame/);
  await assert.rejects(startMovie('unused', process.cwd(), '../bad.tscn', 24, 0, 5), /escapes/);
  await assert.rejects(movieStatus('absent'), /Unknown/);
});

async function wait(id) {
  for (;;) {
    const status = await movieStatus(id);
    if (!['rendering', 'encoding'].includes(status.phase)) return status;
    await sleep(100);
  }
}

test('movie cancellation and nonzero start with audio', { skip: !process.env.GODOT_RENDER_TEST_BIN, timeout: 90000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'test movie-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.after(stopMovies);
  await fs.writeFile(path.join(root, 'project.godot'), 'config_version=5\n[application]\nconfig/name="MCP-movie-export-test"\n[display]\nwindow/size/viewport_width=320\nwindow/size/viewport_height=180\n');
  await fs.writeFile(path.join(root, 'main.tscn'), '[gd_scene format=3]\n[node name="Main" type="Node2D"]\n');
  const start = () => startMovie(process.env.GODOT_RENDER_TEST_BIN, root, 'main.tscn', 24, 2, 8);
  const first = await start();
  await movieStatus(first, true);
  assert.equal((await wait(first)).phase, 'cancelled');
  const job = await wait(await start());
  assert.equal(job.phase, 'complete', job.error);
  t.after(() => fs.rm(path.dirname(job.file), { recursive: true, force: true }));
  const { streams } = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_streams','-of','json',job.file], { encoding: 'utf8' }));
  assert.equal(streams.find(s => s.codec_name === 'h264').nb_frames, '6');
  assert.ok(streams.some(s => s.codec_name === 'aac'));
});
