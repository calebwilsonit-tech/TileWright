import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { blenderStatus } from '../packages/asset-tools/src/install';
import { launchEditor, root, shot } from './helpers';

/**
 * From a sheet to a character in the game, all the way: the editor's own asset tools build the GLBs in the real Blender, the 3D view loads
 * them, and their faces move. Skipped where Blender is not installed; nothing is downloaded by a test.
 */

interface Job {
  name: string;
  tool: 'make_character' | 'make_face';
  input: Record<string, unknown>;
  /** What the engine must make of its skin. */
  skin: 'MeshToonMaterial' | 'MeshPhysicalMaterial' | 'MeshStandardMaterial';
  ink: boolean;
}

const EXAMPLES = path.join(root, 'packages/asset-tools/py/face/drawn/examples');
const example = (name: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(EXAMPLES, `${name}.json`), 'utf8')) as Record<string, unknown>;

const JOBS: Job[] = [
  { name: 'lamp-keeper', tool: 'make_character', input: { sheet: example('lamp-keeper'), drawing: 'art/lamp-keeper.webp' }, skin: 'MeshToonMaterial', ink: true },
  { name: 'fox-post', tool: 'make_character', input: { sheet: example('fox-post') }, skin: 'MeshToonMaterial', ink: true },
  { name: 'ranger', tool: 'make_character', input: { sheet: example('ranger') }, skin: 'MeshStandardMaterial', ink: false },
  { name: 'gumbo', tool: 'make_character', input: { sheet: example('gumbo'), adjust: { eyeSize: 1.1 } }, skin: 'MeshPhysicalMaterial', ink: false },
  { name: 'goblin', tool: 'make_face', input: { kind: 'goblin', textureSize: 512 }, skin: 'MeshStandardMaterial', ink: false },
];

async function create3D(page: Page, name: string): Promise<void> {
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill(name);
  await page.getByTestId('template-world-3d-mocap').locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await page.getByTestId('editor-shell').waitFor();
  await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));
}

test('characters of every style go from the asset tools into the 3D view with their faces, bones and looks', async () => {
  test.skip(!(await blenderStatus()).installed, 'Blender is not installed here.');
  test.setTimeout(240_000);
  const { app, page, errors } = await launchEditor(undefined, {}, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);
  await create3D(page, 'Faces');
  const dir = await page.evaluate(() => window.__store!.state.project!.dir);
  fs.mkdirSync(path.join(dir, 'art'), { recursive: true });
  fs.copyFileSync(path.join(EXAMPLES, 'lamp-keeper.webp'), path.join(dir, 'art/lamp-keeper.webp'));

  const run = (tool: string, input: unknown): Promise<string> =>
    page.evaluate(async ([d, t, i]) => (await (window as unknown as { tilewright: { assets: { run(d: string, t: string, i: unknown): Promise<{ text: string }> } } }).tilewright.assets.run(d as string, t as string, i)).text, [dir, tool, input] as const);
  const said = await Promise.all(JOBS.map((j) => run(j.tool, { name: j.name, ...j.input })));
  for (const text of said) expect(text).toContain('52 face shapes, all checks passed');

  // words in the style of a drawing: the drawing is read, how it is drawn is saved, and someone new is made in it
  expect(await run('read_drawing', { drawing: 'art/lamp-keeper.webp' })).toMatch(/Palette: #/);
  const { line, shading, hand } = JSON.parse(await run('character_guide', { style: String(example('lamp-keeper').style) })) as Record<string, unknown>;
  await run('save_style', { name: 'keeper-ink', style: { what: 'As the lamp keeper is drawn.', ...Object.fromEntries(Object.entries({ line, shading, hand }).filter(([, v]) => v !== undefined)) } });
  expect(await run('make_character', { name: 'postman', sheet: { what: 'A round postman.', palette: { skin: '#d9a27c', cap: '#2f5f8a' } }, style: 'keeper-ink' })).toContain('52 face shapes, all checks passed');
  expect(fs.existsSync(path.join(dir, 'assets/styles/keeper-ink.style.json'))).toBe(true);

  await page.evaluate((names) => {
    const doc = window.__store!.doc!;
    doc.removeEntities(doc.entities.filter((e) => 'mesh3d' in e.components).map((e) => e.id));
    doc.addEntities(names.map((name, i) => ({ name, tags: [], components: { transform: { x: 8 + i, y: 14, h: 0, facing: 2 }, transform3d: { x: 10 + i * 0.42, y: 1, z: 14, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 }, mesh3d: { shape: 'gltf', modelAsset: `assets/models/${name}.glb`, modelOwnSize: true, visible: true } } })) as never);
  }, JOBS.map((j) => j.name));

  // stand in front of them before they are looked at: how much detail a model is loaded with depends on how near it is
  const stand = (): Promise<void> =>
    page.evaluate(() => {
      type V = { set(x: number, y: number, z: number): void };
      const v = (window as unknown as { __viewport3d: { orbit: { target: V; update(): void }; renderer3d: { camera: { position: V } } } }).__viewport3d;
      v.orbit.target.set(10.84, 1.22, 14);
      v.renderer3d.camera.position.set(10.84, 1.36, 15.75);
      v.orbit.update();
    });
  await stand();
  await page.waitForTimeout(1000);

  // what the engine made of each model
  const look = (): Promise<Record<string, { shapes: number; bones: string[]; skin: string; ink: number; triangles: number; pulled: number }>> =>
    page.evaluate(() => {
      type Obj = { name: string; isMesh?: boolean; isBone?: boolean; type: string; morphTargetDictionary?: object; morphTargetInfluences?: number[]; geometry?: { index?: { count: number } }; material?: { name: string; type: string }; traverse(f: (o: Obj) => void): void };
      const r = (window as unknown as { __viewport3d: { renderer3d: { nodes: Map<number, { avatar?: { root: Obj; foundBones: string[] } }> } } }).__viewport3d.renderer3d;
      const out: Record<string, { shapes: number; bones: string[]; skin: string; ink: number; triangles: number; pulled: number }> = {};
      for (const node of r.nodes.values()) {
        const avatar = node.avatar;
        if (!avatar?.foundBones) continue;
        const one = { shapes: 0, bones: avatar.foundBones, skin: '', ink: 0, triangles: 0, pulled: 0 };
        let model = '';
        // a part has only the shapes that move it: together they have them all
        const shapes = new Set<string>();
        let most = 0;
        avatar.root.traverse((o) => {
          if (o.isBone && !model) model = 'yes';
          if (!o.isMesh || !o.material) return;
          if (o.material.name === 'ink line') one.ink++;
          else one.triangles += (o.geometry?.index?.count ?? 0) / 3;
          const own = Object.keys(o.morphTargetDictionary ?? {});
          for (const name of own) shapes.add(name);
          one.pulled = Math.max(one.pulled, ...(o.morphTargetInfluences ?? []));
          const size = o.geometry?.index?.count ?? 0;
          // the biggest part of a face that moves is its skin
          if (own.length && size > most) [most, one.skin] = [size, o.material.type];
        });
        one.shapes = shapes.size;
        if (model) out[Object.keys(out).length] = one;
      }
      return out;
    });
  await expect.poll(async () => Object.keys(await look()).length, { timeout: 30_000 }).toBe(JOBS.length);
  const found = Object.values(await look());
  JOBS.forEach((job, i) => {
    const got = found[i]!;
    expect.soft(got.shapes, job.name).toBe(52);
    expect.soft(got.pulled, `${job.name} at rest`).toBe(0);
    expect.soft(got.bones, job.name).toEqual(expect.arrayContaining(['neck', 'head']));
    expect.soft(got.skin, job.name).toBe(job.skin);
    expect.soft(got.ink > 0, `${job.name} ink`).toBe(job.ink);
    expect.soft(got.triangles, job.name).toBeGreaterThan(3000);
  });

  // look at them, at rest and pulling a face
  const picture = async (weights: Record<string, number>, file: string): Promise<number> => {
    // saving the project may load the models again: wait for all of them
    await expect.poll(async () => Object.keys(await look()).length, { timeout: 30_000 }).toBe(JOBS.length);
    return page
      .evaluate((w) => {
        const v = (window as unknown as { __viewport3d: { renderer3d: { nodes: Map<number, { avatar?: { root: unknown } }>; applyMocapPose(id: number, pose: unknown): void; render(): void; canvas: HTMLCanvasElement } } }).__viewport3d;
        for (const [id, node] of v.renderer3d.nodes) if (node.avatar) v.renderer3d.applyMocapPose(id, { bones: {}, blendshapes: w });
        v.renderer3d.render();
        const c = document.createElement('canvas');
        [c.width, c.height] = [v.renderer3d.canvas.width, v.renderer3d.canvas.height];
        const g = c.getContext('2d')!;
        g.drawImage(v.renderer3d.canvas, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const seen = new Set<number>();
        for (let i = 0; i < d.length; i += 4) seen.add((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!);
        return { seen: seen.size, url: c.toDataURL('image/png') };
      }, weights)
      .then(({ seen, url }) => {
        fs.writeFileSync(shot(file), Buffer.from(url.split(',')[1]!, 'base64'));
        return seen;
      });
  };
  expect(await picture({}, 'characters-rest.png')).toBeGreaterThan(500);
  await picture({ jawOpen: 0.8, mouthSmileLeft: 0.8, mouthSmileRight: 0.8, eyeBlinkLeft: 1 }, 'characters-face.png');
  expect(fs.readFileSync(shot('characters-rest.png')).equals(fs.readFileSync(shot('characters-face.png')))).toBe(false);
  expect(errors).toEqual([]);
  await app.close();
});

test('a generated prop loads its independently baked meshes in the editor', async () => {
  test.skip(!(await blenderStatus()).installed, 'Blender is not installed here.');
  test.setTimeout(240_000);
  const { app, page, errors } = await launchEditor(undefined, {}, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);
  try {
    await create3D(page, 'Kiln');
    await page.getByTestId('btn-open-model-hub').click();
    const panel = page.getByTestId('model-importer-modal');
    await panel.getByText('Create or optimize 3D').click();
    await panel.getByLabel('Asset type').selectOption('prop');
    await panel.getByLabel('New file name').fill('cobalt');
    await panel.getByLabel('Description').fill('blue vase');
    await panel.getByLabel('Triangle target').fill('2000');
    await panel.getByText('Generate model').click();
    await expect(panel).toContainText('cobalt-lod2.glb', { timeout: 180_000 });
    await panel.getByText('✕ Close').click();
    const file = await page.evaluate(() => {
      const doc = window.__store!.doc!;
      doc.addEntities([{ name: 'cobalt', tags: [], components: {
        transform: { x: 8, y: 14, h: 0, facing: 2 },
        transform3d: { x: 10, y: 1, z: 14, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 },
        mesh3d: { shape: 'gltf', modelAsset: 'assets/models/cobalt.glb', modelOwnSize: true, visible: true },
      } }] as never);
      return window.__store!.state.project!.dir;
    });
    const report = JSON.parse(fs.readFileSync(path.join(file, 'assets/models/cobalt-slim.json'), 'utf8')) as { lods: { triangles: number }[] };
    const expected = report.lods.map(l => l.triangles);
    expect(expected[2]).toBeLessThan(expected[1]!);
    await expect.poll(() => page.evaluate(() => {
      type Node = { follow?: object; tierTris: { high: number; medium: number; low: number } };
      const view = (window as unknown as { __viewport3d: { renderer3d: { nodes: Map<number, Node> } } }).__viewport3d;
      const tier = [...view.renderer3d.nodes.values()].find(node => node.follow)?.tierTris;
      return tier && [tier.high, tier.medium, tier.low];
    }), { timeout: 30_000 }).toEqual(expected);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
