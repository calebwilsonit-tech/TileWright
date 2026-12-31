import { link, mkdir, mkdtemp, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  checkProjectVideoFile,
  containedProjectPath,
  listProjectFolder,
  projectPath,
  readProjectBytes,
  readProjectVideoBytes,
  sanitizeProjectFsError,
  verifyVideoHandleContainment,
} from './project-files';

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

test('video containment closes TOCTOU inode/symlink swaps and sanitizes native host paths in FS errors', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'tw-video-toctou-'));
  try {
    const root = path.join(base, 'project');
    const outsideDir = path.join(base, 'outside');
    await mkdir(path.join(root, 'assets/video'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(root, 'assets/video/walk.mp4'), Buffer.from([1, 2, 3, 4]));
    await writeFile(path.join(outsideDir, 'evil.mp4'), Buffer.from([9, 9, 9, 9]));

    // 1. Missing-file FS errors never leak native host paths (base/root/tmpdir)
    const missingErr = await readProjectVideoBytes(root, 'assets/video/does-not-exist.mp4', [], 1024).then(
      () => null,
      (e: unknown) => e,
    );
    expect(missingErr).toBeInstanceOf(Error);
    const missingMsg = (missingErr as Error).message;
    expect(missingMsg).toMatch(/ENOENT/);
    expect(missingMsg).not.toContain(base);
    expect(missingMsg).not.toContain(root);
    expect(missingMsg).not.toContain(os.tmpdir());

    // 2. Direct sanitizer redacts POSIX, Windows and UNC paths while preserving errno codes
    const posixErrno = Object.assign(new Error(`ENOENT: no such file or directory, open '/home/alice/proj/assets/video/x.mp4'`), { code: 'ENOENT' });
    const sanitizedPosix = sanitizeProjectFsError(posixErrno, 'assets/video/x.mp4') as NodeJS.ErrnoException;
    expect(sanitizedPosix.code).toBe('ENOENT');
    expect(sanitizedPosix.message).not.toContain('/home/alice');
    expect(sanitizedPosix.message).toContain('assets/video/x.mp4');

    const winMsg = sanitizeProjectFsError(new Error(`Failed to stat 'C:\\Users\\bob\\proj\\secret.mp4' and \\\\host\\share\\a.mp4`));
    expect(winMsg.message).not.toContain('C:\\Users\\bob');
    expect(winMsg.message).not.toContain('\\\\host\\share');

    // 3. TOCTOU inode swap between open() and verification is rejected BEFORE reading bytes
    if (process.platform !== 'win32') {
      // Rename preserves nlink === 1 on the open handle while replacing the path with a new inode
      await expect(
        readProjectVideoBytes(root, 'assets/video/walk.mp4', [], 1024, {
          afterOpen: async (openedFile) => {
            await rename(openedFile, path.join(root, 'assets/video/walk-moved.mp4'));
            await writeFile(openedFile, Buffer.from([5, 6, 7, 8]));
          },
        }),
      ).rejects.toThrow(/changed while being opened/i);

      // Unlink drops nlink to 0 on the open handle, also rejected before reading
      await expect(
        readProjectVideoBytes(root, 'assets/video/walk.mp4', [], 1024, {
          afterOpen: async (openedFile) => {
            await unlink(openedFile);
            await writeFile(openedFile, Buffer.from([5, 6, 7, 8]));
          },
        }),
      ).rejects.toThrow(/regular project files|changed while being opened/i);

      // 4. TOCTOU directory symlink swap between open() and verification is rejected BEFORE reading bytes
      const dirSwapDir = path.join(root, 'assets/swapdir');
      await mkdir(dirSwapDir, { recursive: true });
      await writeFile(path.join(dirSwapDir, 'clip.mp4'), Buffer.from([1, 2, 3, 4]));
      await expect(
        readProjectVideoBytes(root, 'assets/swapdir/clip.mp4', [], 1024, {
          afterOpen: async () => {
            await rename(dirSwapDir, path.join(root, 'assets/swapdir-old'));
            await symlink(outsideDir, dirSwapDir);
          },
        }),
      ).rejects.toThrow(/links or special files|changed while being opened|ENOENT/i);
    }

    // 5. Direct unit test of handle/inode & canonical root verification
    const goodStat = { isFile: () => true, isSymbolicLink: () => false, nlink: 1, size: 128, dev: 10, ino: 200 };
    expect(() =>
      verifyVideoHandleContainment({
        fhStat: goodStat,
        linkStat: goodStat,
        canonicalStat: goodStat,
        realRoot: '/proj',
        canonicalFile: '/proj/assets/video/ok.mp4',
        deny: [],
        maxBytes: 1024,
        platform: 'linux',
      }),
    ).not.toThrow();

    expect(() =>
      verifyVideoHandleContainment({
        fhStat: { ...goodStat, ino: 200 },
        linkStat: { ...goodStat, ino: 201 },
        canonicalStat: { ...goodStat, ino: 201 },
        realRoot: '/proj',
        canonicalFile: '/proj/assets/video/ok.mp4',
        deny: [],
        maxBytes: 1024,
        platform: 'linux',
      }),
    ).toThrow(/changed while being opened/i);

    expect(() =>
      verifyVideoHandleContainment({
        fhStat: { ...goodStat, ino: 0 },
        linkStat: { ...goodStat, ino: 0 },
        canonicalStat: { ...goodStat, ino: 0 },
        realRoot: 'C:\\proj',
        canonicalFile: 'D:\\outside\\evil.mp4',
        deny: [],
        maxBytes: 1024,
        platform: 'win32',
      }),
    ).toThrow(/links or special files/i);

    // Windows MUST fail closed when inode identity is unavailable (ino === 0) even inside root!
    expect(() =>
      verifyVideoHandleContainment({
        fhStat: { ...goodStat, ino: 0n },
        linkStat: { ...goodStat, ino: 0n },
        canonicalStat: { ...goodStat, ino: 0n },
        realRoot: 'C:\\proj',
        canonicalFile: 'C:\\proj\\assets\\video\\ok.mp4',
        deny: [],
        maxBytes: 1024,
        platform: 'win32',
      }),
    ).toThrow(/verify video file identity/i);

    // Kernel fd canonical path mismatch (parent-directory swap before/after open) is rejected
    expect(() =>
      verifyVideoHandleContainment({
        fhStat: goodStat,
        linkStat: goodStat,
        canonicalStat: goodStat,
        realRoot: '/proj',
        canonicalFile: '/proj/assets/video/ok.mp4',
        fdCanonical: '/outside/secret.mp4',
        deny: [],
        maxBytes: 1024,
        platform: 'linux',
      }),
    ).toThrow(/links or special files/i);

    expect(() =>
      verifyVideoHandleContainment({
        fhStat: goodStat,
        linkStat: goodStat,
        canonicalStat: goodStat,
        realRoot: '/proj',
        canonicalFile: '/proj/assets/video/ok.mp4',
        fdCanonical: '/proj/assets/video/other.mp4',
        deny: [],
        maxBytes: 1024,
        platform: 'linux',
      }),
    ).toThrow(/changed while being opened/i);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
