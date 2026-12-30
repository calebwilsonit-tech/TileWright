import fs from 'node:fs/promises';
import path from 'node:path';

const inside = (root: string, file: string): boolean => {
  const rel = path.relative(root, file);
  return rel !== '' && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel);
};

/** Path relative to the canonical project root, for a file already resolved by resolveIn. */
export async function projectRelative(root: string, resolved: string): Promise<string> {
  return path.relative(await fs.realpath(root), resolved).split(path.sep).join('/');
}

/**
 * A path a tool was given, kept inside the folder it works in: no "..", no other absolute path, and no link that leads out.
 * The file itself need not exist yet.
 */
export async function resolveIn(root: string, file: string): Promise<string> {
  const base = path.resolve(root);
  const full = path.resolve(base, file);
  if (!inside(base, full)) throw new Error(`"${file}" is outside the project folder.`);
  const realBase = await fs.realpath(base);
  // follow links in the part that already exists
  let existing = full;
  const rest: string[] = [];
  for (;;) {
    const real = await fs.realpath(existing).catch(() => null);
    if (real !== null) {
      const target = path.join(real, ...rest);
      if (!inside(realBase, target)) throw new Error(`"${file}" leads outside the project folder.`);
      return target;
    }
    // a link to something that is not there yet could point anywhere
    if (await fs.lstat(existing).then((s) => s.isSymbolicLink(), () => false)) throw new Error(`"${file}" is a broken link.`);
    rest.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
}
