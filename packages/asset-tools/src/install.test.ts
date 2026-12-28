import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blenderHome, blenderStatus, installBlender } from './install';
import { BLENDER_ARCHIVES, BLENDER_VERSION } from './release';

const content = 'pretend archive';
const sha256 = createHash('sha256').update(content).digest('hex');
const archive = { file: 'blender.tar.xz', sha256, executable: 'blender-x/blender' };
/** "Unpacking" writes the program the archive would hold. */
const unpack = async (_file: string, into: string): Promise<void> => {
  await fs.mkdir(path.join(into, 'blender-x'), { recursive: true });
  await fs.writeFile(path.join(into, 'blender-x', 'blender'), '');
};

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-install-test-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const server = (answers: Record<string, () => Response>, asked: string[] = []): typeof fetch =>
  (async (url: string | URL | Request) => {
    const u = String(url);
    asked.push(u);
    return answers[new URL(u).host]!();
  }) as typeof fetch;

const install = (answers: Record<string, () => Response>, asked: string[] = []) =>
  installBlender({ env: { TILEWRIGHT_BLENDER_DIR: dir }, archive, unpack, sources: Object.keys(answers).map((h) => `https://${h}/release`), fetch: server(answers, asked) });

describe('installing Blender', () => {
  it('lives in the app data of the person, on Linux and Windows', () => {
    expect(blenderHome({}, 'linux', '/home/a')).toBe(path.join('/home/a', '.local', 'share', 'tilewright', 'tools', 'blender'));
    expect(blenderHome({ LOCALAPPDATA: '/c/AppData/Local' }, 'win32', '/c')).toBe(path.join('/c/AppData/Local', 'TileWright', 'tools', 'blender'));
  });

  it('pins a full SHA-256 for both systems', () => {
    for (const a of Object.values(BLENDER_ARCHIVES)) {
      expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(a.file).toContain(BLENDER_VERSION);
    }
  });

  it('goes on to a mirror when the first server refuses, and unpacks only the right file', async () => {
    const asked: string[] = [];
    const exe = await install({ 'first.test': () => new Response('challenge', { status: 403 }), 'wrong.test': () => new Response('tampered'), 'good.test': () => new Response(content) }, asked);
    expect(exe).toBe(path.join(dir, BLENDER_VERSION, 'blender-x', 'blender'));
    await expect(fs.stat(exe)).resolves.toBeTruthy();
    expect(asked).toHaveLength(3);
    expect(await fs.readdir(dir)).toEqual([BLENDER_VERSION]);
  });

  it('installs nothing when every checksum is wrong', async () => {
    await expect(install({ 'wrong.test': () => new Response('tampered') })).rejects.toThrow(/checksum is wrong/);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('does not download again once it is there', async () => {
    await install({ 'good.test': () => new Response(content) });
    const asked: string[] = [];
    await install({ 'good.test': () => new Response(content) }, asked);
    expect(asked).toEqual([]);
  });

  it('uses the Blender the person points at', async () => {
    const own = path.join(dir, 'my-blender');
    await fs.writeFile(own, '');
    expect(await blenderStatus({ TILEWRIGHT_BLENDER: own })).toMatchObject({ installed: true, custom: true, executable: own });
    expect(await blenderStatus({ TILEWRIGHT_BLENDER_DIR: dir })).toMatchObject({ installed: false, custom: false });
  });
});
