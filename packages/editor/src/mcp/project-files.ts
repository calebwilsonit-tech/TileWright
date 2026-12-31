import { constants, type BigIntStats, type Stats } from 'node:fs';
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

/** Strip native absolute host paths (POSIX & Windows) from error messages returned to AI/MCP clients. */
export function stripHostPaths(message: string): string {
  return message
    .replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
    .replace(/['"`](?:[A-Za-z]:[\\/][^'"`]+|\\\\[^'"`]+|\/(?:[^'"`\s/]+\/)+[^'"`]*)['"`]/g, "'[project path]'")
    .replace(/\b[A-Za-z]:[\\/][^\s,;'")]+/g, '[project path]')
    .replace(/\\\\[^\s\\,;'"]+\\[^\s,;'")]+/g, '[project path]')
    .replace(/(^|[\s:(,])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/g, '$1[project path]');
}

function safeDisplayRelative(relative?: string): string | null {
  if (!relative) return null;
  const trimmed = relative.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed) || trimmed.includes('..') || trimmed.includes('\0')) {
    return null;
  }
  return trimmed;
}

/** Convert raw Node filesystem errors into sanitized errors that never expose native host paths. */
export function sanitizeProjectFsError(err: unknown, relative?: string): Error {
  const errno = err as NodeJS.ErrnoException | null | undefined;
  const code = typeof errno?.code === 'string' ? errno.code : undefined;
  const rel = safeDisplayRelative(relative);
  const make = (message: string, errCode?: string): Error => {
    const out = new Error(message) as NodeJS.ErrnoException;
    if (errCode) out.code = errCode;
    return out;
  };

  if (code) {
    switch (code) {
      case 'ENOENT':
        return make(rel ? `ENOENT: project file "${rel}" was not found.` : 'ENOENT: project file was not found.', 'ENOENT');
      case 'EACCES':
      case 'EPERM':
        return make('EACCES: permission denied while accessing the project file.', code);
      case 'ELOOP':
        return make('Project tools cannot use links or special files.', 'ELOOP');
      case 'EISDIR':
        return make('EISDIR: expected a regular project file, not a folder.', 'EISDIR');
      case 'ENOTDIR':
        return make('ENOTDIR: a parent segment of the requested path is not a folder.', 'ENOTDIR');
      case 'ENAMETOOLONG':
        return make('The requested project file path is too long.', code);
      case 'ENOSPC':
        return make('Not enough disk space to complete the file operation.', code);
      case 'EROFS':
        return make('The project folder is read-only.', code);
      case 'EBUSY':
      case 'EMFILE':
      case 'ENFILE':
        return make('The project file is temporarily busy or unavailable.', code);
      default:
        return make(`${code}: project file operation failed.`, code);
    }
  }

  const raw = err instanceof Error ? err.message : String(err);
  return new Error(stripHostPaths(raw));
}

function pathApiFor(platform: NodeJS.Platform): typeof path.posix | typeof path.win32 {
  return platform === 'win32' ? path.win32 : path.posix;
}

function isStrictlyInsideRoot(realRoot: string, candidate: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = pathApiFor(platform);
  const normRoot = platform === 'win32' ? p.normalize(realRoot).toLowerCase() : p.normalize(realRoot);
  const normCand = platform === 'win32' ? p.normalize(candidate).toLowerCase() : p.normalize(candidate);
  const rel = p.relative(normRoot, normCand);
  return rel !== '' && rel !== '.' && !rel.startsWith('..') && !p.isAbsolute(rel);
}

function sameCanonicalPath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = pathApiFor(platform);
  const na = p.normalize(a);
  const nb = p.normalize(b);
  return platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

type IdentityStat = Pick<Stats | BigIntStats, 'isFile' | 'nlink' | 'dev' | 'ino'>;
type FileHandleIdentityStat = IdentityStat & Pick<Stats | BigIntStats, 'size'>;
type LinkIdentityStat = IdentityStat & Pick<Stats | BigIntStats, 'isSymbolicLink'>;

export interface VideoHandleVerificationInput {
  fhStat: FileHandleIdentityStat;
  linkStat: LinkIdentityStat;
  canonicalStat: LinkIdentityStat;
  realRoot: string;
  canonicalFile: string;
  /** Kernel-resolved canonical path of the already-open file descriptor (e.g. via `/proc/self/fd/<fd>` on Linux). */
  fdCanonical?: string;
  deny: readonly string[];
  maxBytes: number;
  platform?: NodeJS.Platform;
}

function assertPathAllowedInRoot(
  realRoot: string,
  candidate: string,
  deny: readonly string[],
  platform: NodeJS.Platform,
): void {
  if (!isStrictlyInsideRoot(realRoot, candidate, platform)) {
    throw new Error('Project tools cannot use links or special files.');
  }
  const p = pathApiFor(platform);
  const relPosix = p.relative(realRoot, candidate).split(/[\\/]/).join('/');
  const warning = secretReason(relPosix, deny);
  if (warning) throw new Error(warning);
  if (relPosix.split('/').some((part) => privateDirs.has(part.toLowerCase()))) {
    throw new Error('That path is inside a private project folder.');
  }
}

/**
 * Verify that an already-open file handle refers to a regular, non-linked file strictly inside `realRoot`,
 * matching canonical containment, kernel fd path (when available), and mandatory `(dev, ino)` identity
 * (failing closed if inode identity is unavailable on any platform, including Windows).
 */
export function verifyVideoHandleContainment(input: VideoHandleVerificationInput): void {
  const { fhStat, linkStat, canonicalStat, realRoot, canonicalFile, fdCanonical, deny, maxBytes } = input;
  const platform = input.platform ?? process.platform;

  const fhNlink = BigInt(fhStat.nlink);
  const fhSize = BigInt(fhStat.size);
  const linkNlink = BigInt(linkStat.nlink);
  const canonNlink = BigInt(canonicalStat.nlink);

  if (!fhStat.isFile() || fhNlink !== 1n) {
    throw new Error('Video tools can only read regular project files.');
  }
  if (fhSize <= 0n) {
    throw new Error('That video file is empty.');
  }
  if (fhSize > BigInt(maxBytes)) {
    throw new Error(`The video exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB size limit.`);
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkNlink !== 1n) {
    throw new Error('Project tools cannot use links or special files.');
  }
  if (canonicalStat.isSymbolicLink() || !canonicalStat.isFile() || canonNlink !== 1n) {
    throw new Error('Project tools cannot use links or special files.');
  }

  assertPathAllowedInRoot(realRoot, canonicalFile, deny, platform);

  if (fdCanonical !== undefined) {
    assertPathAllowedInRoot(realRoot, fdCanonical, deny, platform);
    if (!sameCanonicalPath(fdCanonical, canonicalFile, platform)) {
      throw new Error('The video file changed while being opened.');
    }
  }

  const fhDev = BigInt(fhStat.dev);
  const fhIno = BigInt(fhStat.ino);
  const linkDev = BigInt(linkStat.dev);
  const linkIno = BigInt(linkStat.ino);
  const canonDev = BigInt(canonicalStat.dev);
  const canonIno = BigInt(canonicalStat.ino);

  // Fail closed if filesystem does not expose a verifiable file identity (e.g. zero inode on Windows).
  if (fhIno === 0n || linkIno === 0n || canonIno === 0n) {
    throw new Error('Could not verify video file identity.');
  }
  if (fhDev !== canonDev || fhIno !== canonIno || fhDev !== linkDev || fhIno !== linkIno) {
    throw new Error('The video file changed while being opened.');
  }
}

export interface VideoFileHooks {
  /** Test-only hook executed after opening the file descriptor and before containment/inode verification. */
  afterOpen?: (file: string) => Promise<void>;
}

async function resolveOpenHandleCanonicalPath(fd: number): Promise<string | undefined> {
  if (process.platform !== 'linux') return undefined;
  return await realpath(`/proc/self/fd/${fd}`);
}

async function verifyParentDirsNoSymlinks(realRoot: string, targetFile: string): Promise<void> {
  const relDir = path.relative(realRoot, path.dirname(targetFile));
  if (relDir.startsWith('..') || path.isAbsolute(relDir)) {
    throw new Error('Project tools cannot use links or special files.');
  }
  let current = realRoot;
  for (const part of relDir.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const st = await lstat(current);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error('Project tools cannot use links or special files.');
    }
  }
}

async function withVerifiedVideoHandle<T>(
  root: string,
  relative: string,
  deny: readonly string[],
  maxBytes: number,
  action: (fh: Awaited<ReturnType<typeof open>>, size: number, canonicalFile: string) => Promise<T>,
  hooks?: VideoFileHooks,
): Promise<T> {
  if (!isSupportedVideoPath(relative)) {
    throw new Error('Video input must be a .mp4 or .webm file inside the project.');
  }
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const file = await projectPath(root, relative, deny);
    fh = await open(file, constants.O_RDONLY | NO_FOLLOW | (constants.O_NONBLOCK ?? 0));
    await hooks?.afterOpen?.(file);

    const fhStat = await fh.stat({ bigint: true });
    if (!fhStat.isFile() || fhStat.nlink !== 1n) {
      throw new Error('Video tools can only read regular project files.');
    }
    const realRoot = await realpath(root);
    const fdCanonical = await resolveOpenHandleCanonicalPath(fh.fd);
    await verifyParentDirsNoSymlinks(realRoot, file);
    const linkStat = await lstat(file, { bigint: true });
    const canonicalFile = await realpath(file);
    const canonicalStat = await lstat(canonicalFile, { bigint: true });

    if (!sameCanonicalPath(canonicalFile, file)) {
      throw new Error('Project tools cannot use links or special files.');
    }

    verifyVideoHandleContainment({
      fhStat,
      linkStat,
      canonicalStat,
      realRoot,
      canonicalFile,
      fdCanonical,
      deny,
      maxBytes,
    });

    return await action(fh, Number(fhStat.size), canonicalFile);
  } catch (err) {
    throw sanitizeProjectFsError(err, relative);
  } finally {
    if (fh) await fh.close().catch(() => undefined);
  }
}

export async function checkProjectVideoFile(
  root: string,
  relative: string,
  deny: readonly string[],
  maxBytes = MAX_VIDEO_BYTES,
  hooks?: VideoFileHooks,
): Promise<{ file: string; size: number; mime: 'video/mp4' | 'video/webm' }> {
  return withVerifiedVideoHandle(
    root,
    relative,
    deny,
    maxBytes,
    async (_fh, size, canonicalFile) => {
      const mime = relative.trim().toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
      return { file: canonicalFile, size, mime };
    },
    hooks,
  );
}

export async function readProjectVideoBytes(
  root: string,
  relative: string,
  deny: readonly string[],
  maxBytes = MAX_VIDEO_BYTES,
  hooks?: VideoFileHooks,
): Promise<Uint8Array> {
  return withVerifiedVideoHandle(
    root,
    relative,
    deny,
    maxBytes,
    async (fh, size) => {
      const buffer = Buffer.alloc(size);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await fh.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset === maxBytes) {
        const extra = Buffer.alloc(1);
        const { bytesRead } = await fh.read(extra, 0, 1, offset);
        if (bytesRead > 0) {
          throw new Error(`The video exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB size limit.`);
        }
      }
      return buffer.subarray(0, offset);
    },
    hooks,
  );
}

export async function projectPath(root: string, relative: string, deny: readonly string[], folder = false): Promise<string> {
  try {
    const clean = folder && (relative === '' || relative === '.') ? '' : cleanRelative(relative);
    const warning = secretReason(clean, deny);
    if (warning) throw new Error(warning);
    if (clean.split('/').some((part) => privateDirs.has(part.toLowerCase()))) throw new Error('That path is inside a private project folder.');
    return await resolveContained(root, clean);
  } catch (err) {
    throw sanitizeProjectFsError(err, relative);
  }
}

export const containedProjectPath = (root: string, relative: string): Promise<string> =>
  resolveContained(root, cleanRelative(relative)).catch((err) => {
    throw sanitizeProjectFsError(err, relative);
  });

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
  let fd: Awaited<ReturnType<typeof open>> | null = null;
  try {
    fd = await open(file, constants.O_RDONLY | NO_FOLLOW | (constants.O_NONBLOCK ?? 0));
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
  } catch (err) {
    throw sanitizeProjectFsError(err);
  } finally {
    if (fd) await fd.close().catch(() => undefined);
  }
}

export async function listProjectFolder(root: string, relative: string, deny: readonly string[]): Promise<{ name: string; dir: boolean; size?: number }[]> {
  try {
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
  } catch (err) {
    throw sanitizeProjectFsError(err, relative);
  }
}

export async function atomicWrite(file: string, bytes: string | Uint8Array): Promise<void> {
  try {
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
  } catch (err) {
    throw sanitizeProjectFsError(err);
  }
}
