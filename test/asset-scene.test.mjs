import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dependencies, stageAsset, checkOutput } from '../dist/tools/asset-scene.js';

const model = uri => Buffer.from(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri }] }));
test('glTF dependency policy applies to binary and JSON models', () => {
  for (const uri of ['../bad.bin', 'https://example.org/image.jpg', 'a%2fb.bin', 'file:///a.bin', 'a.gd']) {
    assert.throws(() => dependencies(model(uri), false));
  }
  const bytes = model('local.bin');
  const header = Buffer.alloc(20);
  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(bytes.length + 20, 8);
  header.writeUInt32LE(bytes.length, 12);
  header.write('JSON', 16);
  assert.deepEqual(dependencies(Buffer.concat([header, bytes]), true), ['local.bin']);
  assert.throws(() => dependencies(header, true));
});

test('staged model includes buffers and cannot overwrite another import', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const lib = path.join(dir, 'library');
  await fs.mkdir(lib);
  await fs.writeFile(path.join(lib, 'local.bin'), 'test');
  await fs.writeFile(path.join(lib, 'asset.gltf'), model('local.bin'));
  const stage = () => stageAsset(dir, lib, 'asset.gltf', 'boat');
  assert.equal(await stage(), 'res://import_boat/asset.gltf');
  assert.equal(await fs.readFile(path.join(dir, 'import_boat', 'local.bin'), 'utf8'), 'test');
  await assert.rejects(stage, /EEXIST/);
  await assert.rejects(stageAsset(dir, lib, '../import_boat/asset.gltf', 'bad'), /Outside/);
});

test('runtime errors fail even on exit zero', () => {
  assert.throws(() => checkOutput({ code: 0, stdout: '', stderr: 'SCRIPT ERROR: bad call' }), /bad call/);
  assert.throws(() => checkOutput({ code: null, stdout: '', stderr: '', timedOut: true }));
});
