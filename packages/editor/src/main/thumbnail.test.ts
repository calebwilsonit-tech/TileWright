import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_THUMBNAIL_BYTES, readContainedThumbnail } from './thumbnail';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-thumb-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

const CANDIDATES = [
  [['.tilewright', 'thumbnail.jpg'], 'image/jpeg'],
  [['.tilewright', 'thumbnail.png'], 'image/png'],
] as const;

describe('readContainedThumbnail', () => {
  it('reads a valid regular thumbnail inside the project directory', async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, '.tilewright'), { recursive: true });
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    await fs.writeFile(path.join(root, '.tilewright', 'thumbnail.jpg'), bytes);

    const url = await readContainedThumbnail(root, CANDIDATES);
    expect(url).toBe(`data:image/jpeg;base64,${bytes.toString('base64')}`);
  });

  it('rejects a symlinked thumbnail file pointing outside the project', async () => {
    const root = await makeTempDir();
    const outside = await makeTempDir();
    const secret = path.join(outside, 'secret.jpg');
    await fs.writeFile(secret, Buffer.from('SECRET_DATA'));
    await fs.mkdir(path.join(root, '.tilewright'), { recursive: true });
    await fs.symlink(secret, path.join(root, '.tilewright', 'thumbnail.jpg'));

    const url = await readContainedThumbnail(root, CANDIDATES);
    expect(url).toBeUndefined();
  });

  it('rejects a symlinked .tilewright directory pointing outside the project', async () => {
    const root = await makeTempDir();
    const outside = await makeTempDir();
    await fs.writeFile(path.join(outside, 'thumbnail.png'), Buffer.from('OUTSIDE_PNG'));
    await fs.symlink(outside, path.join(root, '.tilewright'), 'dir');

    const url = await readContainedThumbnail(root, CANDIDATES);
    expect(url).toBeUndefined();
  });

  it('rejects oversized files exceeding maxBytes without returning data', async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, '.tilewright'), { recursive: true });
    await fs.writeFile(path.join(root, '.tilewright', 'thumbnail.jpg'), Buffer.alloc(MAX_THUMBNAIL_BYTES + 1, 0x41));

    const url = await readContainedThumbnail(root, CANDIDATES);
    expect(url).toBeUndefined();
  });

  it('rejects empty files and path-traversal candidate segments', async () => {
    const root = await makeTempDir();
    const outside = await makeTempDir();
    await fs.writeFile(path.join(outside, 'escape.jpg'), Buffer.from('NOPE'));
    await fs.mkdir(path.join(root, '.tilewright'), { recursive: true });
    await fs.writeFile(path.join(root, '.tilewright', 'thumbnail.jpg'), Buffer.alloc(0));

    expect(await readContainedThumbnail(root, CANDIDATES)).toBeUndefined();
    expect(
      await readContainedThumbnail(root, [[['..', path.basename(outside), 'escape.jpg'], 'image/jpeg']]),
    ).toBeUndefined();
  });
});
