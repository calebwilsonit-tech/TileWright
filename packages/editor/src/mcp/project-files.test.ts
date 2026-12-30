import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { checkProjectVideoFile, containedProjectPath, listProjectFolder, projectPath, readProjectBytes, readProjectVideoBytes } from './project-files';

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

test('viewport path resolution permits ordinary contained assets that assistant policy excludes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tw-viewport-'));
  try {
    const asset = 'assets/models/exports/private.obj';
    await mkdir(path.join(root, 'assets/models/exports'), { recursive: true });
    await writeFile(path.join(root, asset), 'asset');
    await expect(projectPath(root, asset, [])).rejects.toThrow('private project folder');
    const file = await containedProjectPath(root, asset);
    expect(Buffer.from(await readProjectBytes(file, 128)).toString()).toBe('asset');
    await expect(async () => containedProjectPath(root, '../outside.obj')).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('video file reader enforces project containment, symlinks, extension allowlist and size bounds', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'tw-video-files-'));
  try {
    const root = path.join(base, 'project');
    const outsideDir = path.join(base, 'outside');
    await mkdir(path.join(root, 'assets/video'), { recursive: true });
    await mkdir(path.join(root, '.git'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    const outsideMp4 = path.join(outsideDir, 'secret.mp4');
    await writeFile(outsideMp4, Buffer.from([0x00, 0x00, 0x00, 0x18]));
    await writeFile(path.join(root, 'assets/video/walk.mp4'), Buffer.from([1, 2, 3, 4, 5, 6]));
    await writeFile(path.join(root, 'assets/video/run.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    await writeFile(path.join(root, 'assets/video/empty.mp4'), Buffer.alloc(0));
    await writeFile(path.join(root, 'assets/video/notes.txt'), 'not a video');
    await writeFile(path.join(root, 'assets/video/clip.mov'), Buffer.from([1, 2, 3]));
    await writeFile(path.join(root, '.git/hidden.mp4'), Buffer.from([1, 2, 3]));
    await link(outsideMp4, path.join(root, 'assets/video/hardlink.mp4'));
    if (process.platform !== 'win32') {
      await symlink(outsideMp4, path.join(root, 'assets/video/sym.mp4'));
      await symlink(outsideDir, path.join(root, 'assets/linked'));
    }

    const mp4Info = await checkProjectVideoFile(root, 'assets/video/walk.mp4', [], 1024);
    expect(mp4Info.mime).toBe('video/mp4');
    expect(mp4Info.size).toBe(6);
    expect(Buffer.from(await readProjectVideoBytes(root, 'assets/video/run.webm', [], 1024))).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));

    for (const bad of [
      '../outside/secret.mp4',
      outsideMp4,
      'C:\\outside\\secret.mp4',
      'assets/video/walk.mp4:stream',
      '.git/hidden.mp4',
      'assets/video/hardlink.mp4',
      'assets/video/notes.txt',
      'assets/video/clip.mov',
      'assets/video/empty.mp4',
      'assets/video/missing.mp4',
      ...(process.platform !== 'win32' ? ['assets/video/sym.mp4', 'assets/linked/secret.mp4'] : []),
    ]) {
      await expect(checkProjectVideoFile(root, bad, [], 1024), bad).rejects.toThrow();
      await expect(readProjectVideoBytes(root, bad, [], 1024), bad).rejects.toThrow();
    }

    await expect(checkProjectVideoFile(root, 'assets/video/walk.mp4', [], 4)).rejects.toThrow('size limit');
    await expect(readProjectVideoBytes(root, 'assets/video/walk.mp4', [], 4)).rejects.toThrow('size limit');
    await expect(checkProjectVideoFile(root, 'assets/video/walk.mp4', ['assets/video/**'], 1024)).rejects.toThrow();
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
