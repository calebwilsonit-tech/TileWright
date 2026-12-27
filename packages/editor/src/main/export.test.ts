import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ExportSettingsSchema, buildManifest, defaultSettings, usesMotionCapture } from '@tilewright/exporter';
import { copyPlayer, writeZip } from './export';

vi.mock('electron', () => ({ app: {}, ipcMain: { handle: () => undefined } }));

let dir = '';
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-export-'));
  const put = async (rel: string, text: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), text);
  };
  await put('player/index.html', 'page');
  await put('player/mediapipe/wasm/vision_wasm_internal.wasm', 'a');
  await put('player/mediapipe/wasm/vision_wasm_module_internal.wasm', 'b');
  await put('game/Game', 'run me '.repeat(100));
  await put('game/data/é.txt', 'accent');
  await put('game/.marker', 'no');
  await fs.chmod(path.join(dir, 'game/Game'), 0o755);
});
afterAll(() => fs.rm(dir, { recursive: true, force: true }));

const listing = async (root: string): Promise<string[]> => (await fs.readdir(root, { recursive: true })).map((f) => f.replace(/\\/g, '/')).sort();

describe('the motion-capture files', () => {
  it('are left out of a game that never uses the webcam', async () => {
    await copyPlayer(path.join(dir, 'player'), path.join(dir, 'plain'), false);
    expect(await listing(path.join(dir, 'plain'))).toEqual(['index.html']);
  });

  it('come without the second engine build in a game that does', async () => {
    await copyPlayer(path.join(dir, 'player'), path.join(dir, 'mocap'), true);
    expect(await listing(path.join(dir, 'mocap'))).toEqual(['index.html', 'mediapipe', 'mediapipe/wasm', 'mediapipe/wasm/vision_wasm_internal.wasm']);
  });

  it('are wanted only when something can switch the webcam on', () => {
    expect(usesMotionCapture(['{"mocapAvatar":{"source":"clip","autoStartCamera":false}}'])).toBe(false);
    expect(usesMotionCapture(['{"mocapAvatar":{"source":"live","autoStartCamera": true}}'])).toBe(true);
    expect(usesMotionCapture(['{"then":[{"action":"mocapStartWebcam"}]}'])).toBe(true);
    expect(usesMotionCapture(['game.mocap.startWebcam();'])).toBe(true);
  });
});

describe('the zip file', () => {
  it.skipIf(process.platform !== 'linux')('unpacks with the same files, contents and permissions', async () => {
    const zip = path.join(dir, 'game.zip');
    await writeZip(zip, path.join(dir, 'game'), 'My Game/', new Set(['.marker']));
    const out = path.join(dir, 'out');
    // (bsdtar reads zip files and is on every Linux that has pacman; `unzip` is the other usual one)
    const unpack = (): void => {
      try {
        execFileSync('unzip', ['-q', zip, '-d', out]);
      } catch {
        execFileSync('python3', ['-I', '-c', 'import sys,zipfile,os\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nfor i in z.infolist():\n  p=z.extract(i,sys.argv[2]); os.chmod(p,(i.external_attr>>16)&0o777)', zip, out]);
      }
    };
    unpack();
    expect(await listing(out)).toEqual(['My Game', 'My Game/Game', 'My Game/data', 'My Game/data/é.txt']);
    expect(await fs.readFile(path.join(out, 'My Game/Game'), 'utf8')).toBe('run me '.repeat(100));
    expect((await fs.stat(path.join(out, 'My Game/Game'))).mode & 0o111).not.toBe(0);
  });
});

describe("a game's Steam app ID", () => {
  it('goes from the export settings into game.json', () => {
    const s = ExportSettingsSchema.parse({ ...defaultSettings('G'), steamAppId: 1234560 });
    expect(buildManifest(s, 'scenes/a.scene.json', [], '1').steamAppId).toBe(1234560);
    expect('steamAppId' in buildManifest(defaultSettings('G'), 'scenes/a.scene.json', [], '1')).toBe(false);
  });
});
