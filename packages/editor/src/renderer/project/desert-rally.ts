import { baseProject, sceneFrom, type TemplateDef } from '@tilewright/behaviors';
import {
  C3D,
  DIRT3D,
  FLAG,
  TileMap,
  defaultEnvironment3D,
  defaultOptimization3D,
  defaultTerrain3D,
  defaultWater3D,
  makeCamera3D,
  makeCollider3D,
  makeDirt3D,
  makeMaterial3D,
  makeMesh3D,
  makeParticles3D,
  makeScatter3D,
  makeTransform3D,
  realisticEnvironment3D,
  sampleTerrainHeight3D,
  vehiclePreset3D,
  type EntityData,
  type Material3D,
  type Mesh3D,
  type Transform3D,
} from '@tilewright/runtime';

const SIZE = 64;
const TERRAIN_SIZE = 160;
const SEG = 96;
const POOL = { x: 32, z: 25, r: 9.5 };
const START = { x: 32, z: 52 };

/** Load the bundled code-built rally car GLB in both Electron/Vite renderer and Node test/compat runs. */
async function loadRallyCarBytes(): Promise<Uint8Array> {
  const assetUrl = new URL('../assets/models/rally-car.glb', import.meta.url);
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const res = await fetch(assetUrl.href);
    if (!res.ok) throw new Error(`Could not load rally car model (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  }
  const mod = 'node:fs/promises';
  const { readFile } = (await import(/* @vite-ignore */ mod)) as { readFile(path: URL): Promise<Uint8Array> };
  return new Uint8Array(await readFile(assetUrl));
}

/** Rolling desert dunes with a shallow oasis pool, a smooth canyon rim, and broad outer dunes to the horizon. */
export function rallyHeights(): number[] {
  const out: number[] = [];
  const minX = SIZE / 2 - TERRAIN_SIZE / 2;
  const minZ = SIZE / 2 - TERRAIN_SIZE / 2;
  for (let gz = 0; gz <= SEG; gz++) {
    for (let gx = 0; gx <= SEG; gx++) {
      const x = minX + (gx / SEG) * TERRAIN_SIZE;
      const z = minZ + (gz / SEG) * TERRAIN_SIZE;
      const dunes = 0.45 + 0.28 * Math.sin(x * 0.21 + Math.sin(z * 0.15) * 1.3) + 0.18 * Math.sin(z * 0.27 + x * 0.11);
      const distCenter = Math.hypot(x - SIZE / 2, z - SIZE / 2);
      // Smooth canyon rim around the playable basin without sharp corner spikes, easing back into distant dunes.
      const rimBand = Math.exp(-(((distCenter - 36) / 11) ** 2)) * 4.4;
      const outerDunes = Math.max(0, Math.min(1, (distCenter - 34) / 24)) * (0.65 * Math.sin(x * 0.09) * Math.cos(z * 0.08) + 0.9);
      const pool = Math.max(0, 1 - Math.hypot(x - POOL.x, z - POOL.z) / POOL.r);
      let h = dunes + rimBand + outerDunes - Math.min(1, pool * 2.2) * 1.5;
      // Gently level the starting grid around the rally car so all four tyres rest dead-flush in both Edit and Play modes.
      const startDist = Math.hypot(x - START.x, z - START.z);
      if (startDist < 9.5) {
        const t = Math.max(0, Math.min(1, (startDist - 3.5) / 6.0));
        const blend = 1 - t * t * (3 - 2 * t);
        h = h * (1 - blend) + 0.65 * blend;
      }
      // Math.sin and Math.exp differ in their last bit between builds of Node, so keep fewer digits than that: the same file everywhere,
      // and still far too fine to show as terraces.
      out.push(Math.round(h * 1e6) / 1e6);
    }
  }
  return out;
}

/** A sunlit desert rally course showcasing realistic 3D rendering, physics suspension, dynamic dirt, and water reflections. */
export const desertRally: TemplateDef = {
  id: 'desert-rally',
  name: 'Desert Rally',
  description: 'Drive a rally car across sunlit dunes and through a mirror-still oasis pool. Raycast suspension, spinning & steering wheels, dynamic dust and dirt, soft shadows, ambient occlusion, reflections, caustics, and ACES daylight.',
  build(name) {
    // the terrain is the ground: the tile map underneath is left open
    const map = new TileMap(SIZE, SIZE);
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) map.setFlag(x, y, FLAG.PIT);

    const terrain = defaultTerrain3D({
      enabled: true,
      width: TERRAIN_SIZE,
      depth: TERRAIN_SIZE,
      segments: SEG,
      offsetX: SIZE / 2,
      offsetZ: SIZE / 2,
      baseY: 0,
      heightScale: 9,
      heights: rallyHeights(),
      lowColor: 0xd9b37c,
      midColor: 0xcfa368,
      cliffColor: 0xa06b44,
      peakColor: 0xe0c08f,
      roughness: 0.94,
      surface: 'sand',
      surfaceBump: 0.55,
    });

    const groundAt = (x: number, z: number): number => sampleTerrainHeight3D(x, z, terrain) ?? 0.65;

    const entities: EntityData[] = [];
    const add = (name3: string, t: Partial<Transform3D>, mesh: Partial<Omit<Mesh3D, 'material'>> & { mat?: Partial<Material3D> }, more: Record<string, unknown> = {}, tags: string[] = []): string => {
      const id = `e${entities.length + 1}`;
      const { mat, ...shape } = mesh;
      entities.push({
        id,
        name: name3,
        tags,
        components: {
          transform: { x: t.parent ? START.x : (t.x ?? 0), y: t.parent ? START.z : (t.z ?? 0), h: 0, facing: 2 },
          [C3D.Transform3D]: makeTransform3D(t),
          [C3D.Mesh3D]: makeMesh3D({ ...shape, material: makeMaterial3D(mat) }),
          ...more,
        },
      });
      return id;
    };

    // ---------- the rally car (code-built GLB; nose is +Z, starts facing -Z toward the oasis pool) ----------
    const rally = vehiclePreset3D('rally', {
      bindings: { throttle: 'move_up', brakeReverse: 'move_down', left: 'move_left', right: 'move_right', handbrake: 'jump', reset: 'interact' },
    });
    // Match the rally car GLB's exact wheel hub coordinates (x ±0.795, y 0.325, z +1.30 / -1.25, radius 0.325).
    // At equilibrium compression (~0.138 m on restLength 0.40, spring 22000, g=11), connection.y = 0.325 + 0.262 = 0.587 puts tyre bottoms flush with sand.
    const wheelSpecs: Array<{ node: string; x: number; z: number }> = [
      { node: 'wheel_fr', x: -0.795, z: 1.3 },
      { node: 'wheel_fl', x: 0.795, z: 1.3 },
      { node: 'wheel_rr', x: -0.795, z: -1.25 },
      { node: 'wheel_rl', x: 0.795, z: -1.25 },
    ];
    rally.vehicle.wheels.forEach((wheel, i) => {
      const spec = wheelSpecs[i];
      if (!spec) return;
      wheel.connection = { x: spec.x, y: 0.587, z: spec.z };
      wheel.radius = 0.325;
      wheel.node = spec.node;
    });
    rally.collider = makeCollider3D({ w: 1.82, h: 0.72, d: 4.0, offsetY: 0.74, offsetZ: 0.02 });

    const startY = groundAt(START.x, START.z);
    const carId = add(
      'Rally Car',
      { x: START.x, y: startY, z: START.z, ry: 180 },
      { shape: 'gltf', modelAsset: 'assets/models/rally-car.glb', modelOwnSize: true },
      {
        [C3D.Body3D]: rally.body,
        [C3D.Collider3D]: rally.collider,
        [C3D.Vehicle3D]: rally.vehicle,
        [DIRT3D]: makeDirt3D({ amount: 0, fullAfter: 160, dustColor: 0xd2b384, mudColor: 0x6e4e2e }),
      },
      ['player'],
    );

    // Weathered rusted rally milepost and steel drums beside the starting track (e2 keeps rust material for inspection/tests).
    const rustMetal: Partial<Material3D> = { color: 0x2f7d78, roughness: 0.48, metalness: 0.55, surface: 'rust', surfaceScale: 1.4, surfaceWear: 0.45, surfaceBump: 0.7 };
    const drumX = 35.8;
    const drumZ = 48.2;
    add('Rally Steel Drum', { x: drumX, y: groundAt(drumX, drumZ) - 0.04, z: drumZ, ry: 28 }, { shape: 'cylinder', radius: 0.34, h: 0.96, segments: 18, mat: rustMetal }, {
      [C3D.Collider3D]: makeCollider3D({ shape: 'cylinder', radius: 0.34, height: 0.96, offsetY: 0.48 }),
    });
    const drum2X = 36.55;
    const drum2Z = 47.65;
    add('Trackside Drum', { x: drum2X, y: groundAt(drum2X, drum2Z) - 0.04, z: drum2Z, ry: 112 }, { shape: 'cylinder', radius: 0.34, h: 0.96, segments: 18, mat: { ...rustMetal, color: 0xb8522e, surfaceWear: 0.35 } }, {
      [C3D.Collider3D]: makeCollider3D({ shape: 'cylinder', radius: 0.34, height: 0.96, offsetY: 0.48 }),
    });
    const markerX = 28.2;
    const markerZ = 48.0;
    add('Checkpoint Flag Pole', { x: markerX, y: groundAt(markerX, markerZ) - 0.05, z: markerZ }, { shape: 'cylinder', radius: 0.045, h: 2.4, segments: 10, mat: rustMetal }, {
      [C3D.Collider3D]: makeCollider3D({ shape: 'cylinder', radius: 0.06, height: 2.4, offsetY: 1.2 }),
    });
    add('Checkpoint Pennant', { x: markerX - 0.48, y: groundAt(markerX, markerZ) + 2.02, z: markerZ }, { shape: 'box', w: 0.92, h: 0.48, d: 0.025, mat: { color: 0x187470, roughness: 0.85, metalness: 0.05, doubleSided: true, subsurface: 0.8, subsurfaceColor: 0x35b8ae } });

    // Soft world-space desert dust plumes trailing from both rear tyres when the rally car is moving.
    const dustCfg = makeParticles3D({
      enabled: true,
      color: 0xdcc196,
      endColor: 0xc29e6d,
      rate: 28,
      maxCount: 90,
      lifetime: 1.15,
      size: 1.35,
      speed: 1.05,
      spread: 1.45,
      gravity: 0.25,
      blending: 'normal',
      opacity: 0.42,
      soft: true,
      worldSpace: true,
      minSpeed: 1.2,
    });
    add('Rear Left Dust', { parent: carId, x: 0.78, y: 0.14, z: -1.65 }, { shape: 'empty' }, { [C3D.Particles3D]: { ...dustCfg } }, ['dust']);
    add('Rear Right Dust', { parent: carId, x: -0.78, y: 0.14, z: -1.65 }, { shape: 'empty' }, { [C3D.Particles3D]: { ...dustCfg } }, ['dust']);

    // ---------- the desert canyon: sculpted stepped sandstone mesas & stratified rock outcrops ----------
    const rock: Partial<Material3D> = { color: 0xa66949, roughness: 0.94, metalness: 0, flatShading: true, surface: 'rock', surfaceScale: 0.8, surfaceBump: 1.0, surfaceColor: 0.75 };
    const rockBand: Partial<Material3D> = { ...rock, color: 0x874e34, surfaceScale: 1.1 };
    const rockTalus: Partial<Material3D> = { ...rock, color: 0xbe855c, surfaceScale: 1.25 };
    const rockCap: Partial<Material3D> = { ...rock, color: 0xb57752, surfaceScale: 0.95 };
    const mesas: [number, number, number, number][] = [[8, 12, 5.5, 11], [18, 4, 6, 9], [31, 1, 5, 6.5], [45, 3, 6.5, 10], [57, 11, 6, 13], [60, 28, 5, 9], [4, 29, 5, 10], [6, 46, 4, 7], [59, 46, 4.5, 8]];
    mesas.forEach(([x, z, radius, h], i) => {
      const baseY = groundAt(x, z) - 1.4;
      const sx = 0.88 + (i % 3) * 0.14;
      const sz = 0.78 + ((i + 1) % 3) * 0.18;
      const segs = 8 + (i % 4);
      // 1. Sloped sandstone talus apron sunk deeply into the rim so downhill edges stay grounded
      add('Mesa talus', { x, y: baseY - 1.6, z, ry: i * 37, sx: sx * 1.06, sz: sz * 1.06 }, { shape: 'cone', radius: radius * 1.28, h: h * 0.48, segments: segs, mat: rockTalus });
      // 2. Sculpted cliff core with collider sized to cover the mesa base and talus shoulder
      add('Mesa', { x, y: baseY, z, ry: i * 37, sx, sz }, { shape: 'cylinder', radius, h, segments: segs, mat: rock }, { [C3D.Collider3D]: makeCollider3D({ shape: 'cylinder', radius: radius * Math.max(sx, sz) * 1.08, height: h, offsetY: h / 2 }) });
      // 3. Protruding darker sedimentary iron-oxide stratum band (strictly wider than cliff core to prevent Z-fighting)
      add('Mesa stratum', { x, y: baseY + h * 0.56, z, ry: i * 37, sx: sx * 1.05, sz: sz * 1.05 }, { shape: 'cylinder', radius: radius * 1.04, h: h * 0.16, segments: segs, mat: rockBand });
      // 4. Weathered stepped caprock
      add('Mesa cap', { x: x + 0.45, y: baseY + h - 0.18, z: z + 0.3, ry: i * 61, sx: sx * 0.82, sz: sz * 0.76 }, { shape: 'cylinder', radius: radius * 0.84, h: h * 0.2, segments: 7 + (i % 3), mat: rockCap });
    });

    // Clustered angular sandstone outcrops around the basin and oasis shore
    const boulders: [number, number, number][] = [[24, 37, 0.9], [41, 41, 1.2], [22, 27, 1.1], [40.5, 21, 1.3], [28.5, 23, 0.7], [35.5, 27, 0.6], [32.5, 20, 0.8], [46, 32, 0.8]];
    boulders.forEach(([x, z, radius], i) => {
      const gy = groundAt(x, z);
      add('Outcrop', { x, y: gy - radius * 0.32, z, ry: i * 50, rx: 8 - (i % 3) * 6, rz: -6 + (i % 2) * 12, sx: 1.25, sy: 0.68, sz: 0.92 }, { shape: 'sphere', radius, segments: 6, mat: { ...rock, surfaceScale: 1.6 } }, { [C3D.Collider3D]: makeCollider3D({ shape: 'sphere', radius: radius * 0.85, offsetY: radius * 0.55 }) });
      const ox = x + Math.cos(i * 2.3) * radius * 0.95;
      const oz = z + Math.sin(i * 2.3) * radius * 0.95;
      add('Outcrop slab', { x: ox, y: groundAt(ox, oz) - radius * 0.22, z: oz, ry: i * 83 + 25, rx: 12, rz: -10, sx: 1.1, sy: 0.45, sz: 0.75 }, { shape: 'box', w: radius * 1.15, h: radius * 0.65, d: radius * 0.85, mat: rockTalus });
    });

    // Instanced desert sandstone scree along the western and eastern canyon flanks (1 draw call each, clear of oasis pool)
    add('West Canyon Scree', { x: 15, y: 0, z: 32 }, { shape: 'empty' }, {
      [C3D.Scatter3D]: makeScatter3D({ enabled: true, kind: 'rocks', count: 80, areaW: 14, areaD: 34, seed: 4201, minScale: 0.28, maxScale: 0.85, color: 0xb67e57, secondaryColor: 0x8e593c, windSway: 0, snapToGround: true, castShadow: true }),
    });
    add('East Canyon Scree', { x: 49, y: 0, z: 32 }, { shape: 'empty' }, {
      [C3D.Scatter3D]: makeScatter3D({ enabled: true, kind: 'rocks', count: 80, areaW: 14, areaD: 34, seed: 4202, minScale: 0.28, maxScale: 0.85, color: 0xb67e57, secondaryColor: 0x8e593c, windSway: 0, snapToGround: true, castShadow: true }),
    });

    add('Chase camera', { x: START.x, y: startY + 2.4, z: START.z + 5.8 }, { shape: 'empty' }, {
      [C3D.Camera3D]: makeCamera3D({ followMode: 'thirdPerson', targetTag: 'player', fov: 56, offsetX: 0, offsetY: 2.35, offsetZ: 5.8, lookAtHeight: 1.05, smoothing: 6.5, followHeading: true, headingDamping: 2.8, speedFov: 12, lookAhead: 3 }),
    }, ['camera']);

    const env = defaultEnvironment3D({
      skyColor: 0x2b6ec2,
      horizonColor: 0xcde0f0,
      groundColor: 0xcba678,
      fogColor: 0xdce4ea,
      ambientColor: 0xdce6f2,
      ambientIntensity: 0.5,
      sunColor: 0xfff4e0,
      sunIntensity: 2.15,
      sunX: 16,
      sunY: 22,
      sunZ: -20,
      exposure: 0.96,
      gridVisible: false,
      iblPreset: 'sky',
      iblIntensity: 0.9,
      terrain,
      water: defaultWater3D({ enabled: true, levelY: -0.15, width: 32, depth: 32, color: 0x2e8890, deepColor: 0x12444c, opacity: 0.8, waveHeight: 0.018, waveSpeed: 0.8 }),
      optimization: defaultOptimization3D({ preset: 'custom', shadowMapSize: 2048, maxDrawDistance: 180, lodMediumDistance: 45, lodLowDistance: 90 }),
    });
    const scene = sceneFrom(map, entities);
    const realistic = realisticEnvironment3D(env);
    scene.env3d = defaultEnvironment3D({
      ...env,
      ...realistic,
      shadowSoftness: 1.5,
      volumetricFog: {
        ...realistic.volumetricFog!,
        density: 0.0038,
        heightFalloff: 0.24,
        maxDistance: 130,
        sunScatter: 0.35,
        noise: 0.3,
        color: 0xdce4ea,
      },
      postProcess: {
        ...realistic.postProcess!,
        bloomStrength: 0.1,
        bloomRadius: 0.3,
        bloomThreshold: 1.75,
        vignette: 0.12,
        saturation: 1.03,
        contrast: 1.02,
      },
    });
    scene.events.push({
      id: 'driving-hint', enabled: true, comment: 'Tells the player the controls.', mode: 'all', once: false, forEach: '', breakpoint: false, repeat: 1,
      conditions: [{ type: 'sceneStart', params: {}, negate: false }],
      actions: [{ type: 'message', params: { text: 'W/S or Up/Down: drive, brake, reverse. A/D: steer. Space: handbrake. E: back on your wheels.' } }],
      children: [],
    });
    return {
      project: { ...baseProject(name, []), renderMode: '3d' },
      scene,
      binaryFiles: {
        'assets/models/rally-car.glb': loadRallyCarBytes,
      },
    };
  },
};
