import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { resolveProjectRoot, resourceToAbsolute, absoluteToResource, isInsideProject } from '../context.js';
import { ensureEditor, isMonoProject, resolveVersionSpec } from '../services/toolchain.js';
import { register, json, projectRootParam, versionParam, type Server } from './shared.js';
import { importProject, validateScript } from '../services/editor.js';
import { runGodot } from '../services/processes.js';

// Restrict the bundle to one directory. Never resolve network or escaped URIs.
export function dependencies(data: Buffer, binary: boolean): string[] {
  if (binary && (data.length < 20 || data.toString('ascii', 0, 4) !== 'glTF' ||
      data.readUInt32LE(4) !== 2 || data.readUInt32LE(8) !== data.length ||
      data.readUInt32LE(16) !== 0x4e4f534a || data.readUInt32LE(12) > data.length - 20)) {
    throw new Error('Malformed GLB');
  }
  const bytes = binary ? data.subarray(20, 20 + data.readUInt32LE(12)) : data;
  const refs = new Set<string>();
  const doc = JSON.parse(bytes.toString('utf8'), (key, value) => {
    if (key === 'uri') {
      if (typeof value !== 'string') throw new Error('Invalid URI');
      if (/^data:(image\/(png|jpeg)|application\/(octet-stream|gltf-buffer));base64,[a-z0-9+/=]+$/i.test(value)) return value;
      if (!/^[a-z0-9_-][a-z0-9_ .-]{0,120}\.(bin|png|jpe?g)$/i.test(value)) throw new Error('Unsafe dependency');
      refs.add(value);
    }
    return value;
  });
  if (doc?.asset?.version !== '2.0' || refs.size > 32) throw new Error('Expected glTF 2 with at most 32 dependencies');
  return [...refs];
}

export async function stageAsset(root: string, library: string, source: string, id: string) {
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(id) || !/\.gl(tf|b)$/i.test(source)) throw new Error('Invalid asset');
  const base = await fs.realpath(library);
  const model = path.resolve(base, source);
  let budget = 64 * 1024 ** 2;
  async function read(file: string) {
    if (!isInsideProject(base, file) || !isInsideProject(base, await fs.realpath(file)) ||
        /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(path.basename(file))) throw new Error('Outside asset library or reserved name');
    const stat = await fs.lstat(file);
    if (!stat.isFile() || (budget -= stat.size) < 0) throw new Error('Invalid file or bundle exceeds 64 MiB');
    return fs.readFile(file);
  }
  const name = path.basename(model);
  if (!/^[a-z0-9_-][a-z0-9_ .-]{0,120}\.gl(tf|b)$/i.test(name)) throw new Error('Invalid model filename');
  const data = await read(model);
  const files = new Map([[name, data]]);
  for (const dep of dependencies(data, /\.glb$/i.test(name))) files.set(dep, await read(path.join(path.dirname(model), dep)));
  const dir = path.join(root, 'import_' + id);
  await fs.mkdir(dir); // Exclusive creation prevents overwriting an existing bundle.
  for (const [file, bytes] of files) await fs.writeFile(path.join(dir, file), bytes, { flag: 'wx' });
  return absoluteToResource(root, path.join(dir, name));
}

export function checkOutput(result: { stdout: string; stderr: string; ok?: boolean; code?: number | null; timedOut?: boolean }) {
  const log = result.stdout + '\n' + result.stderr;
  const error = log.match(/^\s*(?:SCRIPT |USER )?ERROR:.*$/im);
  if (result.timedOut || result.ok === false || (result.code !== undefined && result.code !== 0) || error) {
    throw new Error(error?.[0] || log.slice(-1500) || 'Godot check failed');
  }
}

export function registerAssetSceneTools(server: Server): void {
  const common = { project_root: projectRootParam, version: versionParam };
  register(server, {
    name: 'godot_import_asset', title: 'Stage and import a glTF model',
    description: 'Copy trusted GLB or glTF from GODOT_MCP_ASSET_ROOT into a fresh import_<asset_id> folder and run Godot import. Files remain for inspection on failure.',
    schema: { ...common, source: z.string(), asset_id: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/) },
    annotations: { openWorldHint: true },
    handler: async ({ project_root, version, source, asset_id }) => {
      const library = process.env.GODOT_MCP_ASSET_ROOT;
      if (!library || !path.isAbsolute(library)) throw new Error('Configure an absolute GODOT_MCP_ASSET_ROOT first');
      const root = await resolveProjectRoot(project_root);
      const spec = await resolveVersionSpec(version, root);
      const { binary } = await ensureEditor(spec, await isMonoProject(root));
      const resource = await stageAsset(root, library, source, asset_id);
      const result = await importProject(binary, root);
      checkOutput(result);
      const sidecar = await fs.readFile(resourceToAbsolute(root, resource) + '.import', 'utf8');
      if (!/^importer="scene"/m.test(sidecar) || /^valid=false/m.test(sidecar)) throw new Error('Scene import failed');
      return json({ resource, diagnostics: result.diagnostics });
    },
  });
  register(server, {
    name: 'godot_validate_scene', title: 'Smoke test a scene',
    description: 'Import a trusted project, check optional GDScripts and run a scene headlessly for a bounded number of frames. Executes project code.',
    schema: { ...common, scene: z.string(), scripts: z.array(z.string()).max(8).default([]), frames: z.number().int().min(1).max(120).default(4) },
    annotations: { openWorldHint: true },
    handler: async ({ project_root, version, scene, scripts, frames }) => {
      const root = await resolveProjectRoot(project_root);
      const spec = await resolveVersionSpec(version, root);
      const { binary } = await ensureEditor(spec, await isMonoProject(root));
      const resource = await scenePath(root, scene);
      const result = await importProject(binary, root);
      checkOutput(result);
      for (const script of scripts) {
        const file = resourceToAbsolute(root, script);
        if (!/\.gd$/i.test(file) || !isInsideProject(await fs.realpath(root), await fs.realpath(file))) throw new Error('Expected project GDScript');
        checkOutput(await validateScript(binary, root, absoluteToResource(root, file), 15000));
      }
      const run = await runGodot(binary, ['--headless', '--path', root, '--quit-after', String(frames), resource], { cwd: root, timeoutMs: 30000 });
      checkOutput(run);
      return json({ scene: resource, scripts, diagnostics: result.diagnostics, duration_ms: run.durationMs, log: (run.stdout + run.stderr).slice(-2000) });
    },
  });
}

async function scenePath(root: string, input: string): Promise<string> {
  const file = resourceToAbsolute(root, input);
  if (!/\.(tscn|scn)$/i.test(file) || !isInsideProject(await fs.realpath(root), await fs.realpath(file))
      || !(await fs.stat(file)).isFile()) throw new Error('Expected a scene inside the project');
  return absoluteToResource(root, file);
}
