import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveIn } from './paths';

/**
 * Putting a tool's files into a project all at once: each is staged beside where it goes, whatever it replaces is kept in
 * `.tilewright/asset-backups/<id>/`, and only then are they renamed into place. A failure puts everything back.
 */

export interface Write {
  /** Where it goes: an absolute path inside the project. */
  to: string;
  /** A file to copy, or the text to write. */
  from?: string;
  text?: string;
}

export interface Committed {
  /** Give this to `restoreBackup` to undo. */
  id: string;
  /** Files that were there before, as paths inside the project. */
  replaced: string[];
}

interface Manifest {
  files: { path: string; backup: string | null; sha: string }[];
}

const BACKUPS = '.tilewright/asset-backups';
const KEPT_BACKUPS = 10;

const slashed = (root: string, file: string): string => path.relative(root, file).split(path.sep).join('/');
const sha = async (file: string): Promise<string | null> => {
  try {
    return createHash('sha256').update(await fs.readFile(file)).digest('hex');
  } catch {
    return null;
  }
};
const staged = (file: string): string => `${file}.tw-new-${randomBytes(4).toString('hex')}`;

export async function commitFiles(root: string, writes: Write[], label: string): Promise<Committed> {
  const realRoot = await fs.realpath(path.resolve(root));
  const id = `${new Date().toISOString().replace(/[^0-9]/g, '')}-${label}-${randomBytes(3).toString('hex')}`;
  const dir = await resolveIn(root, `${BACKUPS}/${id}`);
  const manifest: Manifest = { files: [] };
  const temps: string[] = [];
  const placed: number[] = [];
  try {
    await fs.mkdir(dir, { recursive: true });
    for (const [i, w] of writes.entries()) {
      await fs.mkdir(path.dirname(w.to), { recursive: true });
      const was = await fs.lstat(w.to).catch(() => null);
      if (was && !was.isFile()) throw new Error(`"${slashed(realRoot, w.to)}" is not a file, so it cannot be replaced.`);
      const backup = was ? `${i}-${path.basename(w.to)}` : null;
      if (backup) await fs.copyFile(w.to, path.join(dir, backup));
      const temp = staged(w.to);
      temps.push(temp);
      if (w.from !== undefined) await fs.copyFile(w.from, temp);
      else await fs.writeFile(temp, w.text ?? '');
      manifest.files.push({ path: slashed(realRoot, w.to), backup, sha: (await sha(temp))! });
    }
    await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    for (const [i, w] of writes.entries()) {
      await fs.rename(temps[i]!, w.to);
      placed.push(i);
    }
  } catch (e) {
    let restored = true;
    for (const i of placed) {
      const { backup } = manifest.files[i]!;
      await (backup ? fs.copyFile(path.join(dir, backup), writes[i]!.to) : fs.rm(writes[i]!.to, { force: true })).catch(() => (restored = false));
    }
    for (const temp of temps) await fs.rm(temp, { force: true }).catch(() => undefined);
    // if something could not be put back, the copies are the only ones left: keep them
    if (restored) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(restored ? `Nothing was changed: the files could not be written (${why}).` : `The files could not be written (${why}). The earlier ones are kept in ${BACKUPS}/${id}.`, { cause: e });
  }
  await prune(path.dirname(dir), id);
  return { id, replaced: manifest.files.filter((f) => f.backup).map((f) => f.path) };
}

async function prune(folder: string, keep: string): Promise<void> {
  const all = (await fs.readdir(folder).catch(() => [])).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEPT_BACKUPS))) if (old !== keep) await fs.rm(path.join(folder, old), { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Undo one `commitFiles`: replaced files come back, new ones go. Refused when any of them has changed since, so that later work
 * is not thrown away.
 */
export async function restoreBackup(root: string, id: string): Promise<string[]> {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('There is no such backup.');
  const dir = await resolveIn(root, `${BACKUPS}/${id}`);
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => Promise.reject(new Error('That backup is not there any more.')))) as Manifest;
  const files = await Promise.all(manifest.files.map(async (f) => ({ ...f, to: await resolveIn(root, f.path) })));
  for (const f of files) if ((await sha(f.to)) !== f.sha) throw new Error(`"${f.path}" has changed since it was made, so it was left as it is. The earlier files are in ${BACKUPS}/${id}.`);
  for (const f of files) {
    if (!f.backup) {
      await fs.rm(f.to, { force: true });
      continue;
    }
    const temp = staged(f.to);
    await fs.copyFile(path.join(dir, path.basename(f.backup)), temp);
    await fs.rename(temp, f.to);
  }
  await fs.rm(dir, { recursive: true, force: true });
  return files.map((f) => f.path);
}
