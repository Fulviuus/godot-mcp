import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { resolveProjectRoot, resourceToAbsolute, absoluteToResource, isInsideProject } from '../context.js';
import { ensureEditor, isMonoProject, resolveVersionSpec } from '../services/toolchain.js';
import { register, json, projectRootParam, versionParam, type Server } from './shared.js';
import os from 'node:os';
import { runGodot } from '../services/processes.js';
import { image } from './shared.js';

async function scenePath(root: string, input: string): Promise<string> {
  const file = resourceToAbsolute(root, input);
  if (!/\.(tscn|scn)$/i.test(file) || !isInsideProject(await fs.realpath(root), await fs.realpath(file))
      || !(await fs.stat(file)).isFile()) throw new Error('Expected a scene inside the project');
  return absoluteToResource(root, file);
}

function png(dir: string, frame: number): string {
  return path.join(dir, 'frame' + String(frame).padStart(8, '0') + '.png');
}

// Render through the requested frames so physics and animation receive preroll.
export async function captureFrames(binary: string, root: string, scene: string, frames: number[], fps: number) {
  const resource = await scenePath(root, scene);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'godot-preview-'));
  const count = Math.max(...frames) + 1;
  const keep = new Set(frames);
  let success = false;
  try {
    const result = await runGodot(binary, [
      '--path', root, '--fixed-fps', String(fps), '--write-movie', path.join(dir, 'frame.png'),
      '--quit-after', String(count), resource,
    ], { cwd: root, timeoutMs: 120000 });
    const error = (result.stdout + '\n' + result.stderr).match(/^\s*(?:SCRIPT |USER )?ERROR:.*$/im);
    if (result.timedOut || result.code !== 0 || error) {
      throw new Error(error?.[0] || result.stderr.slice(-1500) || 'Preview failed or timed out');
    }
    const files = [];
    for (const frame of keep) {
      const file = png(dir, frame);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || !stat.size) throw new Error('Missing preview frame ' + frame);
      files.push({ frame, file, bytes: stat.size });
    }
    success = true;
    return { scene: resource, fps, files };
  } finally {
    for (let i = 0; i < count; ++i) {
      if (!success || !keep.has(i)) await fs.rm(png(dir, i), { force: true });
    }
    await fs.rm(path.join(dir, 'frame.wav'), { force: true });
    if (!success) await fs.rmdir(dir).catch(() => {});
  }
}

export function registerFramePreviewTools(server: Server): void {
  register(server, {
    name: 'godot_render_preview', title: 'Render selected PNG frames',
    description: 'Run a trusted, already imported scene with a graphical display. Return zero-based PNG frames in a temporary folder and inline the first if small. No bridge required.',
    schema: {
      project_root: projectRootParam, version: versionParam, scene: z.string(),
      frames: z.array(z.number().int().min(0).max(119)).min(1).max(12),
      fps: z.number().int().min(1).max(120).default(24),
    },
    annotations: { openWorldHint: true },
    handler: async ({ project_root, version, scene, frames, fps }) => {
      const root = await resolveProjectRoot(project_root);
      const spec = await resolveVersionSpec(version, root);
      const { binary } = await ensureEditor(spec, await isMonoProject(root));
      const result = await captureFrames(binary, root, scene, frames, fps);
      const response = json(result);
      const first = result.files[0];
      if (first.bytes <= 2 * 1024 ** 2) {
        response.content.push(...image((await fs.readFile(first.file)).toString('base64')).content);
      }
      return response;
    },
  });
}
