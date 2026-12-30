import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, readdir, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { cleanRelative, secretReason } from '../../../assistant/src/path-rules';

const privateDirs = new Set(['.git', '.tilewright', 'node_modules', 'dist', 'release', 'exports', 'saves']);
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
export const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
const VIDEO_EXT = /\.(mp4|webm)$/i;

export function isSupportedVideoPath(relative: string): boolean {
  return VIDEO_EXT.test(relative.trim());
}

export async function checkProjectVideoFile(
  root: string,
  relative: string,
  deny: readonly string[],
  maxBytes = MAX_VIDEO_BYTES,
): Promise<{ file: string; size: number; mime: 'video/mp4' | 'video/webm' }> {
  if (!isSupportedVideoPath(relative)) {
    throw new Error('Video input must be a .mp4 or .webm file inside the project.');
  }
  const file = await projectPath(root, relative, deny);
  const fd = await open(file, constants.O_RDONLY | NO_FOLLOW | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.nlink !== 1) throw new Error('Video tools can only read regular project files.');
    if (st.size <= 0) throw new Error('That video file is empty.');
    if (st.size > maxBytes) throw new Error(`The video exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB size limit.`);
    const mime = relative.trim().toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
    return { file, size: st.size, mime };
  } finally {
    await fd.close();
  }
}

export async function readProjectVideoBytes(
  root: string,
  relative: string,
  deny: readonly string[],
  maxBytes = MAX_VIDEO_BYTES,
): Promise<Uint8Array> {
  if (!isSupportedVideoPath(relative)) {
    throw new Error('Video input must be a .mp4 or .webm file inside the project.');
  }
  const file = await projectPath(root, relative, deny);
  const fd = await open(file, constants.O_RDONLY | NO_FOLLOW | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.nlink !== 1) throw new Error('Video tools can only read regular project files.');
    if (st.size <= 0) throw new Error('That video file is empty.');
    if (st.size > maxBytes) throw new Error(`The video exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB size limit.`);
    const buffer = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await fd.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } finally {
    await fd.close();
  }
}

export async function projectPath(root: string, relative: string, deny: readonly string[], folder = false): Promise<string> {
  const clean = folder && (relative === '' || relative === '.') ? '' : cleanRelative(relative);
  const warning = secretReason(clean, deny);
  if (warning) throw new Error(warning);
  if (clean.split('/').some((part) => privateDirs.has(part.toLowerCase()))) throw new Error('That path is inside a private project folder.');
  return resolveContained(root, clean);
}

export const containedProjectPath = (root: string, relative: string): Promise<string> => resolveContained(root, cleanRelative(relative));

async function resolveContained(root: string, clean: string): Promise<string> {
  const realRoot = await realpath(root);
  let current = realRoot;
  for (const part of clean.split('/').filter(Boolean)) {
    current = path.join(current, part);
    const stat = await lstat(current).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (stat && (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)))) {
      throw new Error('Project tools cannot use links or special files.');
    }
  }
  return current;
}

export async function readProjectBytes(file: string, max: number): Promise<Uint8Array> {
  const fd = await open(file, constants.O_RDONLY | NO_FOLLOW | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.nlink !== 1) throw new Error('Project tools can only read regular project files.');
    if (st.size > max) throw new Error(`The file exceeds the ${Math.round(max / 1024)} KiB read limit.`);
    const buffer = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await fd.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } finally {
    await fd.close();
  }
}

export async function listProjectFolder(root: string, relative: string, deny: readonly string[]): Promise<{ name: string; dir: boolean; size?: number }[]> {
  const folder = await projectPath(root, relative, deny, true);
  const entries = await readdir(folder, { withFileTypes: true });
  const parent = relative === '.' ? '' : relative;
  const results = await Promise.all(entries.slice(0, 5000).map(async (entry) => {
    if ((!entry.isFile() && !entry.isDirectory()) || privateDirs.has(entry.name.toLowerCase()) ||
      secretReason(parent ? `${parent}/${entry.name}` : entry.name, deny)) return null;
    if (entry.isDirectory()) return { name: entry.name, dir: true };
    const st = await lstat(path.join(folder, entry.name)).catch(() => null);
    return st?.isFile() && st.nlink === 1 ? { name: entry.name, dir: false, size: st.size } : null;
  }));
  return results.filter((item) => item !== null);
}

export async function atomicWrite(file: string, bytes: string | Uint8Array): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.tw-${randomUUID()}.tmp`);
  const mode = await lstat(file).then((st) => st.mode & 0o777, () => 0o666);
  const fd = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, mode);
  try {
    try {
      await fd.writeFile(bytes);
    } finally {
      await fd.close();
    }
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}
