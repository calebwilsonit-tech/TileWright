import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { assertOutsideEngine } from './settings-projects';

it('allows a separate Projects folder and rejects destinations in the engine checkout', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tilewright-projects-'));
  try {
    const engine = path.join(root, 'engine');
    const pkg = path.join(engine, 'packages', 'editor');
    await fs.mkdir(pkg, { recursive: true });
    await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: '@tilewright/editor' }));
    await fs.writeFile(path.join(engine, '.git'), 'gitdir: path to worktree');
    await fs.symlink(engine, path.join(root, 'linked-engine'), 'junction');
    await expect(assertOutsideEngine(path.join(root, 'TileWright Games', 'New game'))).resolves.toBeUndefined();
    await expect(assertOutsideEngine(path.join(engine, 'games', 'New game'))).rejects.toThrow(/inside the engine repository/);
    await expect(assertOutsideEngine(path.join(root, 'linked-engine', 'New game'))).rejects.toThrow(/inside the engine repository/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
