import { baseProject, sceneFrom, type TemplateDef } from '@tilewright/behaviors';
import {
  C3D,
  FLAG,
  TileMap,
  defaultEnvironment3D,
  defaultOptimization3D,
  defaultTerrain3D,
  defaultWater3D,
  makeCamera3D,
  makeCollider3D,
  makeMaterial3D,
  makeMesh3D,
  makeParticles3D,
  makeTransform3D,
  realisticEnvironment3D,
  vehiclePreset3D,
  type EntityData,
  type Material3D,
  type Mesh3D,
  type Transform3D,
} from '@tilewright/runtime';

const SIZE = 64;
const SEG = 64;
const POOL = { x: 32, z: 25, r: 9.5 };

/** Dunes with a shallow pool and a rising rim. Rounded, so the scene file stays small. */
export function rallyHeights(): number[] {
  const out: number[] = [];
  for (let gz = 0; gz <= SEG; gz++) {
    for (let gx = 0; gx <= SEG; gx++) {
      const x = (gx / SEG) * SIZE;
      const z = (gz / SEG) * SIZE;
      const dunes = 0.45 + 0.3 * Math.sin(x * 0.23 + Math.sin(z * 0.17) * 1.4) + 0.2 * Math.sin(z * 0.31 + x * 0.11);
      const rim = Math.max(0, Math.hypot(x - SIZE / 2, z - SIZE / 2) - 25);
      const pool = Math.max(0, 1 - Math.hypot(x - POOL.x, z - POOL.z) / POOL.r);
      out.push(Math.round((dunes + rim * rim * 0.055 - Math.min(1, pool * 2.2) * 1.5) * 100) / 100);
    }
  }
  return out;
}

/** A lit desert race that uses every technique in docs/realism.md, one object or setting for each. */
export const desertRally: TemplateDef = {
  id: 'desert-rally',
  name: 'Desert Rally (realism showcase)',
  description: 'Drive a rusted buggy across dunes and through a mirror-still pool. Procedural sand, rock and rust, soft shadows, ambient occlusion, reflections, caustics, volumetric dust, bloom and ACES, with no texture files.',
  build(name) {
    // the terrain is the ground: the tile map underneath is left open
    const map = new TileMap(SIZE, SIZE);
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) map.setFlag(x, y, FLAG.PIT);

    const entities: EntityData[] = [];
    const add = (name3: string, t: Partial<Transform3D>, mesh: Partial<Omit<Mesh3D, 'material'>> & { mat?: Partial<Material3D> }, more: Record<string, unknown> = {}, tags: string[] = []): string => {
      const id = `e${entities.length + 1}`;
      const { mat, ...shape } = mesh;
      entities.push({
        id,
        name: name3,
        tags,
        components: {
          transform: { x: t.parent ? SIZE / 2 : (t.x ?? 0), y: t.parent ? 52 : (t.z ?? 0), h: 0, facing: 2 },
          [C3D.Transform3D]: makeTransform3D(t),
          [C3D.Mesh3D]: makeMesh3D({ ...shape, material: makeMaterial3D(mat) }),
          ...more,
        },
      });
      return id;
    };

    // ---------- the buggy (its front is +Z; it starts turned toward the pool) ----------
    const buggy = vehiclePreset3D('buggy', {
      bindings: { throttle: 'move_up', brakeReverse: 'move_down', left: 'move_left', right: 'move_right', handbrake: 'jump', reset: 'interact' },
    });
    const car = add('Buggy', { x: 32, y: 1.3, z: 52, ry: 180 }, { shape: 'empty' }, {
      [C3D.Body3D]: buggy.body,
      [C3D.Collider3D]: buggy.collider,
      [C3D.Vehicle3D]: buggy.vehicle,
    }, ['player']);
    const paint: Partial<Material3D> = { color: 0x1c8f8a, roughness: 0.35, metalness: 0.45, surface: 'rust', surfaceScale: 1.3, surfaceWear: 0.42, surfaceBump: 0.8, rimStrength: 0.35 };
    const chrome: Partial<Material3D> = { color: 0xd8dde2, roughness: 0.14, metalness: 1, surface: 'rust', surfaceScale: 2, surfaceWear: 0.3 };
    const dark: Partial<Material3D> = { color: 0x17181a, roughness: 0.75, metalness: 0.2 };
    add('Chassis', { parent: car, y: 0.55 }, { shape: 'box', w: 1.7, h: 0.5, d: 3.3, mat: paint });
    add('Cabin', { parent: car, y: 1.05, z: -0.15 }, { shape: 'box', w: 1.35, h: 0.5, d: 1.7, mat: paint });
    add('Rear louvres', { parent: car, y: 1.08, z: -1.02, rx: 12 }, { shape: 'box', w: 1.15, h: 0.38, d: 0.08, mat: dark });
    add('Air scoop', { parent: car, y: 1.55, z: 0.1 }, { shape: 'box', w: 0.5, h: 0.22, d: 0.5, mat: chrome });
    add('Rear bumper', { parent: car, y: 0.5, z: -1.75 }, { shape: 'box', w: 1.9, h: 0.2, d: 0.22, mat: chrome });
    // each wheel is a pivot the vehicle steers, spins and moves with the suspension, with the tyre and a spoke on it
    // (a cylinder stands on its origin; laid on its side it reaches from there toward -X)
    buggy.vehicle.wheels.forEach((wheel, i) => {
      const { x, z } = wheel.connection;
      // the nose is +Z, so +X is the driver's left
      const name = `Wheel ${z > 0 ? 'front' : 'rear'} ${x > 0 ? 'left' : 'right'}`;
      const pivot = add(name, { parent: car, x, y: 0.48, z }, { shape: 'empty' });
      wheel.node = pivot;
      add(`Tyre ${i + 1}`, { parent: pivot, x: 0.2, rz: 90 }, { shape: 'cylinder', radius: wheel.radius, h: 0.4, segments: 28, mat: { color: 0x1b1a19, roughness: 0.95, metalness: 0, surface: 'dirt', surfaceScale: 3 } });
      add(`Spoke ${i + 1}`, { parent: pivot, y: -0.3 }, { shape: 'box', w: 0.44, h: 0.6, d: 0.1, mat: chrome });
    });
    for (const wx of [0.62, -0.62]) {
      add('Tail light', { parent: car, x: wx, y: 0.75, z: -1.68 }, { shape: 'box', w: 0.26, h: 0.2, d: 0.08, mat: { color: 0x7a0a08, emissive: 0xff2a12, emissiveIntensity: 2.2, roughness: 0.3 } });
    }
    for (const wx of [-0.45, -0.15, 0.15, 0.45]) {
      add('Exhaust', { parent: car, x: wx, y: 0.36, z: -1.65, rx: -90 }, { shape: 'cylinder', radius: 0.085, h: 0.32, segments: 14, mat: chrome });
      add('Exhaust flame', { parent: car, x: wx, y: 0.36, z: -1.95, rx: -90 }, { shape: 'cone', radius: 0.08, h: 0.75, segments: 12, mat: { color: 0xff8a1e, emissive: 0xff7a18, emissiveIntensity: 5, roughness: 1, castShadow: false } });
    }
    add('Exhaust sparks', { parent: car, y: 0.4, z: -2.1 }, { shape: 'empty' }, { [C3D.Particles3D]: makeParticles3D({ color: 0xffc15a, endColor: 0xff3a08, rate: 26, lifetime: 0.6, size: 0.07, speed: 0.9, spread: 0.7, gravity: 0.6 }) });
    add('Flag pole', { parent: car, x: 0.8, y: 0.95, z: -1.35 }, { shape: 'cylinder', radius: 0.03, h: 2.2, segments: 8, mat: chrome });
    add('Flag', { parent: car, x: 1.42, y: 2.35, z: -1.35 }, { shape: 'box', w: 1.2, h: 0.75, d: 0.02, mat: { color: 0xa3150f, roughness: 0.9, metalness: 0, doubleSided: true, subsurface: 1.6, subsurfaceColor: 0xff3a1c } });

    // ---------- the canyon ----------
    const rock: Partial<Material3D> = { color: 0xa8512b, roughness: 0.95, metalness: 0, flatShading: true, surface: 'rock', surfaceScale: 0.8, surfaceBump: 1.1, surfaceColor: 0.85 };
    const mesas: [number, number, number, number][] = [[8, 12, 5.5, 11], [18, 4, 6, 9], [31, 1, 5, 6.5], [45, 3, 6.5, 10], [57, 11, 6, 13], [60, 28, 5, 9], [4, 29, 5, 10], [6, 46, 4, 7], [59, 46, 4.5, 8]];
    mesas.forEach(([x, z, radius, h], i) => {
      add('Mesa', { x, y: -0.5, z, ry: i * 37, sz: 0.8 + (i % 3) * 0.2 }, { shape: 'cylinder', radius, h, segments: 9 + (i % 4), mat: rock }, { [C3D.Collider3D]: makeCollider3D({ shape: 'cylinder', radius: radius * 0.95, height: h, offsetY: h / 2 }) });
      add('Mesa cap', { x: x + 0.6, y: h - 0.6, z: z + 0.4, ry: i * 61 }, { shape: 'cylinder', radius: radius * 0.72, h: h * 0.22, segments: 8, mat: rock });
    });
    const boulders: [number, number, number][] = [[24, 37, 0.9], [41, 41, 1.2], [22, 27, 1.1], [40.5, 21, 1.3], [28.5, 23, 0.7], [35.5, 27, 0.6], [32.5, 20, 0.8], [46, 32, 0.8]];
    boulders.forEach(([x, z, radius], i) => {
      const wet = Math.hypot(x - POOL.x, z - POOL.z) < POOL.r * 0.8;
      add('Boulder', { x, y: wet ? -1.1 : 0.1, z, ry: i * 50, sy: 0.75 }, { shape: 'sphere', radius, segments: 10, mat: { ...rock, surfaceScale: 1.6 } }, { [C3D.Collider3D]: makeCollider3D({ shape: 'sphere', radius: radius * 0.9, offsetY: radius }) });
    });

    add('Chase camera', { x: 32, y: 4, z: 59 }, { shape: 'empty' }, {
      [C3D.Camera3D]: makeCamera3D({ followMode: 'thirdPerson', targetTag: 'player', fov: 58, offsetX: 0, offsetY: 2.7, offsetZ: 6.2, lookAtHeight: 1.3, smoothing: 7, followHeading: true, headingDamping: 4, speedFov: 14, lookAhead: 3 }),
    }, ['camera']);

    const env = defaultEnvironment3D({
      skyColor: 0x8a6a4a,
      horizonColor: 0xf2b872,
      groundColor: 0x5a3420,
      fogColor: 0xc98a52,
      ambientColor: 0xd9b08c,
      ambientIntensity: 0.35,
      sunColor: 0xffd9a0,
      sunIntensity: 3.6,
      sunX: 9,
      sunY: 15,
      sunZ: -26,
      exposure: 0.95,
      gridVisible: false,
      iblPreset: 'sky',
      iblIntensity: 0.6,
      terrain: defaultTerrain3D({ enabled: true, width: SIZE, depth: SIZE, segments: SEG, offsetX: SIZE / 2, offsetZ: SIZE / 2, baseY: 0, heightScale: 9, heights: rallyHeights(), lowColor: 0xc27a42, midColor: 0xb56a36, cliffColor: 0x9a4d28, peakColor: 0xc98a5a, roughness: 0.95, surface: 'sand', surfaceBump: 0.7 }),
      water: defaultWater3D({ enabled: true, levelY: -0.15, width: 40, depth: 40, color: 0x3d6f6a, deepColor: 0x12302f, opacity: 0.7, waveHeight: 0.02, waveSpeed: 0.8 }),
      optimization: defaultOptimization3D({ preset: 'custom', shadowMapSize: 2048, maxDrawDistance: 160, lodMediumDistance: 40, lodLowDistance: 80 }),
    });
    const scene = sceneFrom(map, entities);
    scene.env3d = defaultEnvironment3D({ ...env, ...realisticEnvironment3D(env) });
    scene.events.push({
      id: 'driving-hint', enabled: true, comment: 'Tells the player the controls.', mode: 'all', once: false, forEach: '', breakpoint: false, repeat: 1,
      conditions: [{ type: 'sceneStart', params: {}, negate: false }],
      actions: [{ type: 'message', params: { text: 'W/S or Up/Down: drive, brake, reverse. A/D: steer. Space: handbrake. E: back on your wheels.' } }],
      children: [],
    });
    return { project: { ...baseProject(name, []), renderMode: '3d' }, scene };
  },
};
