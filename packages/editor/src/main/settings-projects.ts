import fs from 'node:fs/promises';
import path from 'node:path';

/** Resolve the actual location, even if the final folders have yet to be created. */
export async function realLocation(dir: string): Promise<string> {
  const absolute = path.resolve(dir);
  try {
    return await fs.realpath(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = path.dirname(absolute);
    if (parent === absolute) throw error;
    return path.join(await realLocation(parent), path.basename(absolute));
  }
}

export async function assertOutsideEngine(dir: string): Promise<void> {
  let folder = await realLocation(dir);
  while (true) {
    const editorPackage = await fs.readFile(path.join(folder, 'packages', 'editor', 'package.json'), 'utf8')
      .then((text) => (JSON.parse(text) as { name?: string } | null)?.name).catch(() => undefined);
    if (editorPackage === '@tilewright/editor' && await fs.access(path.join(folder, '.git')).then(() => true, () => false)) {
      throw new Error('Tilewright cannot create projects inside the engine repository. Choose a Projects folder outside the repository.');
    }
    const parent = path.dirname(folder);
    if (parent === folder) return;
    folder = parent;
  }
}
