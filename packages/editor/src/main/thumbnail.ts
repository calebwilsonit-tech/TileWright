import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';

export const MAX_THUMBNAIL_BYTES = 1024 * 1024;

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Safely reads the first valid thumbnail image inside `rootDir` as a data URL.
 * Rejects symlinks (at any intermediate segment or on the file itself), non-regular files,
 * paths escaping `rootDir`, empty files, and files exceeding `maxBytes` without loading
 * oversized files into memory.
 */
export async function readContainedThumbnail(
  rootDir: string,
  candidates: readonly (readonly [readonly string[], string])[],
  maxBytes = MAX_THUMBNAIL_BYTES,
): Promise<string | undefined> {
  let realRoot: string;
  try {
    const rootStat = await fs.stat(rootDir);
    if (!rootStat.isDirectory()) return undefined;
    realRoot = await fs.realpath(rootDir);
  } catch {
    return undefined;
  }

  for (const [parts, mime] of candidates) {
    if (parts.length === 0) continue;
    let cur = realRoot;
    let safe = true;

    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i]!;
      if (!seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\')) {
        safe = false;
        break;
      }
      cur = path.join(cur, seg);
      if (!isInside(realRoot, cur)) {
        safe = false;
        break;
      }
      try {
        const st = await fs.lstat(cur);
        if (st.isSymbolicLink()) {
          safe = false;
          break;
        }
        if (i < parts.length - 1) {
          if (!st.isDirectory()) {
            safe = false;
            break;
          }
        } else {
          if (!st.isFile() || st.size <= 0 || st.size > maxBytes) {
            safe = false;
            break;
          }
        }
      } catch {
        safe = false;
        break;
      }
    }
    if (!safe) continue;

    let realFile: string;
    try {
      realFile = await fs.realpath(cur);
    } catch {
      continue;
    }
    if (!isInside(realRoot, realFile)) continue;

    const noFollow = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;
    let fh: fs.FileHandle | null = null;
    try {
      fh = await fs.open(realFile, fsConstants.O_RDONLY | noFollow);
      const st = await fh.stat();
      if (!st.isFile() || st.size <= 0 || st.size > maxBytes) continue;
      const buf = Buffer.allocUnsafe(maxBytes + 1);
      let total = 0;
      while (total < buf.length) {
        const { bytesRead } = await fh.read(buf, total, buf.length - total, total);
        if (bytesRead <= 0) break;
        total += bytesRead;
      }
      if (total > 0 && total <= maxBytes) {
        return `data:${mime};base64,${buf.subarray(0, total).toString('base64')}`;
      }
    } catch {
      /* try next candidate */
    } finally {
      await fh?.close().catch(() => {});
    }
  }

  return undefined;
}
