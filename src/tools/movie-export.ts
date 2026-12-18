import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { resolveProjectRoot, resourceToAbsolute, absoluteToResource, isInsideProject } from '../context.js';
import { ensureEditor, isMonoProject, resolveVersionSpec } from '../services/toolchain.js';
import { register, json, projectRootParam, versionParam, type Server } from './shared.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';

async function scenePath(root: string, input: string): Promise<string> {
  const file = resourceToAbsolute(root, input);
  if (!/\.(tscn|scn)$/i.test(file) || !isInsideProject(await fs.realpath(root), await fs.realpath(file))
      || !(await fs.stat(file)).isFile()) throw new Error('Expected a scene inside the project');
  return absoluteToResource(root, file);
}

function png(dir: string, frame: number): string {
  return path.join(dir, 'frame' + String(frame).padStart(8, '0') + '.png');
}

type Job = {
  id: string; dir: string; total: number; started: number;
  phase: 'rendering' | 'encoding' | 'complete' | 'failed' | 'cancelled';
  child?: ChildProcess; reason?: string; file?: string; elapsed_ms?: number;
};
const jobs = new Map<string, Job>();
const active = (j: Job) => j.phase === 'rendering' || j.phase === 'encoding';

function abort(j: Job, reason: string) {
  if (!active(j) || j.reason) return;
  j.reason = reason;
  j.child?.kill('SIGKILL');
}

export function stopMovies() {
  for (const job of jobs.values()) abort(job, 'cancelled');
}

function run(job: Job, cwd: string, cmd: string, args: string[]) {
  if (job.reason) throw new Error(job.reason);
  return new Promise<void>((resolve, reject) => {
    const child = job.child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const pipe of [child.stdout, child.stderr]) {
      pipe.on('data', chunk => {
        log += chunk.toString();
        if (log.length > 1024 ** 2) abort(job, 'Excessive process output');
      });
    }
    child.once('error', reject);
    child.once('close', code => {
      job.child = undefined;
      const error = log.match(/^\s*(?:SCRIPT |USER )?ERROR:.*$/im);
      if (job.reason || code !== 0 || error) {
        reject(new Error(job.reason || error?.[0] || log.slice(-1500) || 'Process failed'));
      } else resolve();
    });
  });
}

async function render(job: Job, root: string, binary: string, scene: string, fps: number, start: number) {
  const timer = setTimeout(() => abort(job, 'Timed out after five minutes'), 300000);
  try {
    await run(job, root, binary, [
      '--path', root, '--fixed-fps', String(fps), '--write-movie', path.join(job.dir, 'frame.png'),
      '--quit-after', String(job.total), scene,
    ]);
    for (let i = start; i < job.total; ++i) {
      const stat = await fs.lstat(png(job.dir, i));
      if (!stat.isFile() || !stat.size) throw new Error('Missing frame ' + i);
    }
    job.phase = 'encoding';
    const file = path.join(job.dir, 'movie.mp4');
    await run(job, job.dir, process.env.GODOT_MCP_FFMPEG || 'ffmpeg', [
      '-nostdin', '-loglevel', 'error', '-n', '-framerate', String(fps), '-start_number', String(start),
      '-i', 'frame%08d.png', '-ss', String(start / fps), '-i', 'frame.wav',
      '-t', String((job.total - start) / fps), '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:a', 'aac', '-movflags', '+faststart', file,
    ]);
    if (!(await fs.stat(file)).size || job.reason) throw new Error(job.reason || 'Empty movie');
    job.file = file;
    job.phase = 'complete';
  } catch (error) {
    job.reason ??= String(error);
    job.phase = job.reason === 'cancelled' ? 'cancelled' : 'failed';
  } finally {
    clearTimeout(timer);
    job.elapsed_ms = Date.now() - job.started;
    for (let i = 0; i < job.total; ++i) await fs.rm(png(job.dir, i), { force: true }).catch(() => {});
    await fs.rm(path.join(job.dir, 'frame.wav'), { force: true }).catch(() => {});
    if (!job.file) {
      await fs.rm(path.join(job.dir, 'movie.mp4'), { force: true }).catch(() => {});
      await fs.rmdir(job.dir).catch(() => {});
    }
  }
}

export async function startMovie(binary: string, root: string, scene: string, fps: number, start: number, end: number) {
  if (start >= end) throw new Error('Expected from_frame < to_frame_exclusive');
  const resource = await scenePath(root, scene);
  const disk = await fs.statfs(os.tmpdir());
  if (disk.bavail * disk.bsize < 512 * 1024 ** 2 + end * 10 * 1024 ** 2) throw new Error('Low temporary disk space');
  if ([...jobs.values()].some(active)) throw new Error('A movie is already running');
  const job: Job = { id: randomUUID(), dir: '', total: end, started: Date.now(), phase: 'rendering' };
  if (jobs.size >= 32) jobs.delete(jobs.keys().next().value!);
  jobs.set(job.id, job);
  try {
    job.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'godot-movie-'));
  } catch (err) {
    jobs.delete(job.id);
    throw err;
  }
  void render(job, root, binary, resource, fps, start);
  return job.id;
}

export async function movieStatus(id: string, cancel = false) {
  const job = jobs.get(id);
  if (!job) throw new Error('Unknown movie job');
  if (cancel) abort(job, 'cancelled');
  const count = job.phase === 'rendering'
    ? (await fs.readdir(job.dir).catch(() => [] as string[])).filter(n => /^frame\d{8}\.png$/.test(n)).length
    : undefined;
  return { job_id: id, phase: job.phase, frames_on_disk: count, frames_including_preroll: job.total,
    file: job.file, error: job.reason, elapsed_ms: job.elapsed_ms ?? Date.now() - job.started };
}

export function registerMovieExportTools(server: Server): void {
  register(server, {
    name: 'godot_render_movie', title: 'Render an MP4 movie',
    description: 'Render a trusted imported scene with Godot Movie Maker and FFmpeg. Start with scene and to_frame_exclusive. Poll or cancel with action and job_id. Requires a graphical session.',
    schema: {
      project_root: projectRootParam, version: versionParam, scene: z.string().optional(),
      action: z.enum(['start', 'status', 'cancel']).default('start'), job_id: z.string().uuid().optional(),
      fps: z.number().int().min(1).max(120).default(24),
      from_frame: z.number().int().min(0).max(599).default(0),
      to_frame_exclusive: z.number().int().min(1).max(600).optional(),
    },
    annotations: { openWorldHint: true },
    handler: async ({ action, job_id, project_root, version, scene, fps, from_frame, to_frame_exclusive }) => {
      if (action !== 'start') {
        if (!job_id) throw new Error('Expected job_id');
        return json(await movieStatus(job_id, action === 'cancel'));
      }
      if (job_id || !scene || !to_frame_exclusive) throw new Error('Expected scene and to_frame_exclusive');
      const root = await resolveProjectRoot(project_root);
      const spec = await resolveVersionSpec(version, root);
      const { binary } = await ensureEditor(spec, await isMonoProject(root));
      const id = await startMovie(binary, root, scene, fps, from_frame, to_frame_exclusive);
      return json({ job_id: id });
    },
  });
}
