import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Renderer3D } from '../packages/runtime/src/render3d/renderer3d';
import { launchEditor } from './helpers';

/** A small original GLB: a tree of overlapping leaf cards, a figure with skinned locks and
 * a pleated cape, and a stone marker. No animation clips, idle motion or painted wind weights. */
function windScene(): Buffer {
  const chunks: Buffer[] = [], bufferViews: object[] = [], accessors: object[] = [];
  const nodes: object[] = [{ name: 'hips' }], meshes: object[] = [], materials: object[] = [];
  let at = 0;
  function add(data: Float32Array | Uint8Array, type: string, count: number, more = {}) {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: at, byteLength: bytes.length });
    chunks.push(bytes);
    at += bytes.length;
    return accessors.push({ bufferView: bufferViews.length - 1, componentType: data instanceof Uint8Array ? 5121 : 5126, count, type, ...more }) - 1;
  }
  function part(name: string, color: number, pieces: THREE.BufferGeometry[], skin = false, cutout = false) {
    const g = mergeGeometries(pieces.map((p) => p.index ? p.toNonIndexed() : p));
    g.computeBoundingBox();
    const count = g.attributes.position!.count;
    const attributes: Record<string, number> = {
      POSITION: add(g.attributes.position!.array as Float32Array, 'VEC3', count, { min: g.boundingBox!.min.toArray(), max: g.boundingBox!.max.toArray() }),
      NORMAL: add(g.attributes.normal!.array as Float32Array, 'VEC3', count),
    };
    if (skin) {
      attributes.JOINTS_0 = add(new Uint8Array(count * 4), 'VEC4', count);
      attributes.WEIGHTS_0 = add(Float32Array.from({ length: count * 4 }, (_, i) => i % 4 === 0 ? 1 : 0), 'VEC4', count);
    }
    nodes.push({ name, mesh: meshes.length, ...(skin ? { skin: 0 } : {}) });
    meshes.push({ name, primitives: [{ attributes, material: materials.length }] });
    materials.push({ name, doubleSided: true, alphaMode: cutout ? 'MASK' : 'OPAQUE',
      pbrMetallicRoughness: { baseColorFactor: [...new THREE.Color(color).toArray(), 1], metallicFactor: 0 } });
  }
  const oval = (x: number, y: number, z: number, w: number, h: number, d: number) =>
    new THREE.SphereGeometry(1, 16, 12).scale(w, h, d).translate(x, y, z);
  part('Bark_wood', 0x714733, [new THREE.CylinderGeometry(0.065, 0.16, 2.35, 10).translate(-1.72, 1.175, 0)]);
  const rand = THREE.MathUtils.seededRandom;
  rand(1203);
  for (let k = 0; k < 3; k++) {
    part('foliage_cards_' + k, [0x368e63, 0x73b958, 0x286652][k]!, Array.from({ length: 115 }, () => {
      const a = rand() * Math.PI * 2, r = Math.sqrt(rand());
      const card = new THREE.CircleGeometry(1, 6).scale(0.094, 0.23, 1).rotateX(rand() - 0.5).rotateZ(2.4 * rand() - 1.2);
      return card.translate(-1.72 + Math.cos(a) * r * 0.82, 2.44 + Math.sin(a) * r * 1.04, rand() * 0.7);
    }), false, true);
  }
  part('Stone', 0x8599ae, [new THREE.BoxGeometry(0.64, 1.9, 0.7).translate(2.1, 0.95, 0), new THREE.OctahedronGeometry(0.44).translate(2.1, 1.98, 0)]);
  part('Ground', 0x384962, [new THREE.BoxGeometry(6.3, 0.2, 1.5).translate(0, -0.1, 0)]);
  part('Boots', 0x282539, [-1, 1].map((x) => new THREE.CylinderGeometry(0.16, 0.13, 1.25).translate(0.37 + x * 0.23, 0.625, 0)));
  part('Head', 0xe4a77d, [oval(0.37, 2.82, 0, 0.42, 0.49, 0.38)], true);
  const cape = new THREE.PlaneGeometry(1, 1, 40, 32);
  const p = cape.attributes.position!;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    p.setXYZ(i, 0.37 + x * (1.03 - 0.79 * y), 1.46 + y * 1.72 + x * x * 0.29, 0.24 + Math.cos(x * 30) * 0.045);
  }
  cape.computeVertexNormals();
  part('Cape', 0xdf3745, [cape], true);
  part('Hair', 0x9a4823, [oval(0.37, 3.13, 0.17, 0.455, 0.31, 0.4), ...Array.from({ length: 16 }, (_, i) => {
    const x = (i - 7.5) / 16;
    return oval(0.37 + x * 0.86, 2.68, 0.48 - 0.45 * x * x, 0.073, 0.63 + rand() * 0.16, 0.12);
  })], true);
  const inverseBindMatrices = add(Float32Array.from(new THREE.Matrix4().elements), 'MAT4', 1);
  const text = Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes, meshes, materials, skins: [{ joints: [0], inverseBindMatrices }], accessors, bufferViews, buffers: [{ byteLength: at }],
  }));
  const json = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]);
  const words = (...n: number[]) => Buffer.from(Uint32Array.from(n).buffer);
  return Buffer.concat([words(0x46546c67, 2, 28 + json.length + at, json.length, 0x4e4f534a), json, words(at, 0x004e4942), ...chunks]);
}

type View = { __viewport3d: { renderer3d: Renderer3D; orbit: { target: THREE.Vector3 } } };
const active = (page: Page) => page.evaluate(() => (window as unknown as View).__viewport3d.renderer3d.windActive);

// Capture two scheduled draws. Several display frames can pass between them on a slow GPU.
const preview = (page: Page) => page.evaluate(async () => {
  const r = (window as unknown as View).__viewport3d.renderer3d;
  const canvas = document.createElement('canvas');
  canvas.width = 192; canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grab = (after: number) => new Promise<string>((resolve) => {
    let frame = r.renderer.info.render.frame;
    const check = (now: number): void => {
      const current = r.renderer.info.render.frame;
      const drawn = current !== frame;
      frame = current;
      if (now < after || !drawn) {
        requestAnimationFrame(check);
        return;
      }
      ctx.drawImage(r.canvas, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL());
    };
    requestAnimationFrame(check);
  });
  const before = await grab(0);
  const after = await grab(performance.now() + 60);
  const hair = r.entitiesGroup.getObjectByName('Hair') as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  return { moving: before !== after, material: hair.material.uuid, version: hair.material.version };
});

test('scene wind moves leaf cards, skinned hair and cloth, with pinned roots and rigid scenery', async () => {
  test.setTimeout(150_000);
  const { app, page, workDir, errors } = await launchEditor(undefined, {}, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);
  page.on('console', (m) => {
    if (m.type() === 'warning' && /WebGL|shader|GL_INVALID/i.test(m.text())) errors.push(m.text());
  });
  try {
    await page.getByTestId('btn-new-project').click();
    await page.getByTestId('project-name-input').fill('Breeze');
    await page.getByTestId('template-world-3d-mocap').locator('..').click();
    await page.getByTestId('btn-create-project').click();
    await page.getByTestId('editor-shell').waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => '__viewport3d' in window && !!window.__store?.doc);
    const models = path.join(workDir, 'Breeze', 'assets', 'models');
    fs.mkdirSync(models, { recursive: true });
    fs.writeFileSync(path.join(models, 'scene.glb'), windScene());
    await page.evaluate(() => {
      const doc = window.__store!.doc!;
      doc.removeEntities(doc.entities.slice(2).map((e) => e.id));
      doc.updateEntities(['e1', 'e2'], 'Wind study', (e) => {
        const camera = e.id === 'e2';
        // The pixel regions below are defined in the fixture's unrotated coordinates.
        Object.assign(e.components.transform3d as object, { x: 60, y: camera ? 9.8 : 8, z: camera ? 58 : 50, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 });
        if (camera) Object.assign(e.components.camera3d as object, { projection: 'orthographic', orthoSize: 2.2, zoom: 1, followMode: 'fixed' });
        else {
          delete e.components.mocapAvatar;
          delete e.components.controller3d;
          Object.assign(e.components.mesh3d as object, { shape: 'gltf', modelAsset: 'assets/models/scene.glb', modelOwnSize: true, lod: { enabled: false } });
        }
      });
      doc.setEnv3D({ gridVisible: false, shadows: false, fogEnabled: false, windStrength: 1.6, windDirection: 0, windTurbulence: 0.6 });
      const v = (window as unknown as View).__viewport3d;
      v.orbit.target.set(60, 9.8, 50);
      v.renderer3d.camera.position.set(60, 9.8, 56);
    });
    await expect.poll(() => active(page), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => page.evaluate(() => !!(window as unknown as View).__viewport3d.renderer3d.entitiesGroup.getObjectByName('Hair')), { timeout: 20_000 }).toBe(true);
    const original = await preview(page);
    expect(original.moving).toBe(true);
    const strength = page.getByTestId('wind-strength');
    await strength.fill('0');
    await strength.press('Enter');
    await expect.poll(() => active(page)).toBe(false);
    expect(await preview(page)).toEqual({ ...original, moving: false });
    await page.keyboard.press('Control+z');
    await expect(strength).toHaveValue('1.6');
    await expect.poll(() => active(page)).toBe(true);
    expect(await preview(page)).toEqual(original);
    await page.getByTestId('btn-play').click();
    await page.waitForFunction(() => !!window.__play && (window as unknown as View).__viewport3d.renderer3d.activeCamera.type === 'OrthographicCamera');
    await expect.poll(() => active(page), { timeout: 20_000 }).toBe(true);
    await page.getByTestId('btn-pause').click();
    expect((await preview(page)).moving).toBe(false);
    await page.getByTestId('btn-pause').click();
    expect((await preview(page)).moving).toBe(true);
    const result = await page.evaluate(() => {
      const r = (window as unknown as View).__viewport3d.renderer3d;
      const w = r.canvas.width, h = r.canvas.height;
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      const frame = (dt: number) => {
        r.syncWorld(window.__play!.sim.world, dt, true);
        r.render();
        ctx.drawImage(r.canvas, 0, 0);
        return ctx.getImageData(0, 0, w, h);
      };
      const capture = () => canvas.toDataURL().split(',')[1]!;
      // Fixed time intervals, all in one task, so GPU speed and animation-frame scheduling don't affect the test.
      const first = frame(0);
      const paused = frame(0);
      const next = frame(0.6);
      const windy = capture();
      const last = frame(0.47);
      const env = window.__store!.doc!.env3d!;
      r.applyEnvironment({ ...env, windStrength: 0 });
      const still = frame(0);
      const calm = capture();
      const later = frame(1);
      const regions = {
        foliage: [-2.85, 1.25, -0.52, 3.8], hair: [-0.26, 2.39, 1.25, 3.2], cloth: [-0.47, 0.45, 1.46, 1.85],
        stone: [1.65, 0.1, 2.57, 2.46], trunk: [-1.94, 0.07, -1.5, 1.11], scalp: [0.02, 3.22, 0.72, 3.55],
      };
      const difference = (a: ImageData, b: ImageData, i: number) =>
        Math.max(Math.abs(a.data[i]! - b.data[i]!), Math.abs(a.data[i + 1]! - b.data[i + 1]!), Math.abs(a.data[i + 2]! - b.data[i + 2]!));
      let calmChanges = 0, pausedChanges = 0;
      const counts: Record<string, number> = {};
      const diff = ctx.createImageData(w, h);
      const boxes = Object.entries(regions);
      for (let i = 0; i < w * h * 4; i += 4) {
        if (difference(still, later, i)) calmChanges++;
        if (difference(first, paused, i)) pausedChanges++;
        const delta = Math.max(difference(first, next, i), difference(next, last, i));
        if (delta > 10) {
          const x = (i / 4 % w - w / 2) * 4.4 / h, y = 1.8 - (Math.floor(i / 4 / w) - h / 2) * 4.4 / h;
          for (const [name, box] of boxes) if (x > box[0]! && y > box[1]! && x < box[2]! && y < box[3]!) counts[name] = (counts[name] ?? 0) + 1;
        }
        const change = difference(still, next, i);
        diff.data.set([change * 4, change * 2, change, 255], i);
      }
      ctx.putImageData(diff, 0, 0);
      return { counts, calmChanges, pausedChanges, images: { calm, windy, diff: capture() }, gl: r.renderer.getContext().getError() };
    });
    if (process.env.WIND_PROOF) for (const [name, png] of Object.entries(result.images)) {
      const dest = path.join(process.env.WIND_PROOF, name + '.png');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, Buffer.from(png, 'base64'));
    }
    console.log('Wind changed pixels', result.counts);
    expect(errors).toEqual([]);
    expect(result.gl).toBe(0);
    expect(result.calmChanges).toBe(0);
    expect(result.pausedChanges).toBe(0);
    for (const part of ['foliage', 'hair', 'cloth']) expect(result.counts[part] ?? 0, part).toBeGreaterThan(35);
    for (const part of ['stone', 'trunk', 'scalp']) expect(result.counts[part] ?? 0, part).toBe(0);
  } finally {
    await app.close();
  }
});
