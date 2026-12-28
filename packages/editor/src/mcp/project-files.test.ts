import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { listProjectFolder, projectPath, readProjectBytes } from './project-files';

test('project file tools deny traversal, secrets, aliases and links to another project', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'tw-mcp-files-'));
  try {
    const root = path.join(base, 'project');
    const sibling = path.join(base, 'sibling');
    await mkdir(root);
    await mkdir(sibling);
    const outside = path.join(sibling, 'outside.txt');
    await writeFile(outside, 'private');
    await writeFile(path.join(root, '.env'), 'private');
    await writeFile(path.join(root, 'prefs.txt'), 'private');
    await writeFile(path.join(root, 'public.txt'), 'visible');
    const deny = ['prefs.txt'];
    await link(outside, path.join(root, 'hardlink.txt'));
    for (const file of ['../sibling/outside.txt', outside, 'C:\\outside.txt', 'folder%2fescape', 'con.txt', 'normal.txt:stream', '.env', 'prefs.txt', 'hardlink.txt']) {
      await expect(projectPath(root, file, deny), file).rejects.toThrow();
    }
    if (process.platform !== 'win32') {
      await symlink(sibling, path.join(root, 'linked'), 'dir');
      await symlink(path.join(sibling, 'does-not-exist'), path.join(root, 'dangling.txt'));
      await symlink(path.join(root, '.env'), path.join(root, 'alias.txt'));
      for (const file of ['linked/outside.txt', 'linked/new.txt', 'dangling.txt', 'alias.txt']) {
        await expect(projectPath(root, file, deny), file).rejects.toThrow();
      }
    }
    await expect(listProjectFolder(root, '', deny)).resolves.toEqual([{ name: 'public.txt', dir: false, size: 7 }]);
    const inside = await projectPath(root, 'public.txt', deny);
    expect(Buffer.from(await readProjectBytes(inside, 8)).toString()).toBe('visible');
    await expect(readProjectBytes(inside, 2)).rejects.toThrow('read limit');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
