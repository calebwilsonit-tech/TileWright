import '../../bundled';
import { MAIN_SCENE_PATH, allPluginTemplates, baseProject, crateEntity, playerEntity, sceneFrom, type TemplateDef } from '@tilewright/behaviors';

export { MAIN_SCENE_PATH, crateEntity, playerEntity };
import {
  C3D,
  FLAG,
  LEVEL_HEIGHT_3D,
  SLOPE,
  TileMap,
  defaultEnvironment3D,
  makeCamera3D,
  makeCollider3D,
  makeLight3D,
  makeMesh3D,
  makeParticles3D,
  makeSprite3D,
  makeTransform3D,
  type EntityData,
} from '@tilewright/runtime';

import { desertRally } from './desert-rally';

export type Template = TemplateDef;

/** Showcase 3D + AI Face & Body Mocap starter world: ready to play & drive with your webcam! */
const world3dMocap: Template = {
  id: 'world-3d-mocap',
  name: '3D adventure',
  description: 'Press Play and hold W to reach the green pad and lift the gate. Try face and body capture anytime.',
  build(name) {
    const map = new TileMap(24, 24);
    for (let y = 0; y < 24; y++) {
      for (let x = 0; x < 24; x++) {
        map.set(x, y, (x + y) % 2 === 0 ? 1 : 3, 0);
      }
    }
    // Stone perimeter pillars & raised north sanctuary plaza
    for (let i = 0; i < 24; i++) {
      for (const [x, y] of [[i, 0], [i, 23], [0, i], [23, i]] as const) map.set(x, y, 5, 2);
    }
    for (let y = 4; y <= 9; y++) {
      for (let x = 7; x <= 16; x++) map.set(x, y, 2, 1);
    }
    // Ramps leading up to the sanctuary
    map.set(11, 10, 2, 0);
    map.setSlope(11, 10, SLOPE.N, 'stairs');
    map.set(12, 10, 2, 0);
    map.setSlope(12, 10, SLOPE.N, 'stairs');
    // Decorative moat ponds
    for (let y = 13; y <= 15; y++) {
      for (const x of [5, 6, 17, 18]) {
        map.set(x, y, 1, 0);
        map.setFlag(x, y, FLAG.WATER);
      }
    }

    const entities: EntityData[] = [
      {
        id: 'e1',
        name: 'AI Mocap Hero',
        tags: ['player'],
        components: {
          transform: { x: 12, y: 14, h: 0, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: 12, y: 0, z: 14, ry: 180 }),
          [C3D.Mesh3D]: makeMesh3D({
            shape: 'humanoid',
            humanoid: {
              skinColor: 0xf1c29b,
              shirtColor: 0x3b82f6,
              pantsColor: 0x1e293b,
              hairColor: 0x2a1d17,
              accentColor: 0x38bdf8,
              eyeColor: 0x0f172a,
            },
          }),
          controller3d: {
            speed: 5.0,
            runSpeed: 8.5,
            jumpSpeed: 6.5,
            gravity: 16.5,
            turnSpeed: 10,
            floorY: 0,
            mocapJump: true,
          },
          mocapAvatar: {
            source: 'live',
            clipName: '',
            trackBody: true,
            trackFace: true,
            trackHands: false,
            mirror: true,
            upperBodyOnly: false,
            rootMotion: true,
            smoothing: 0.45,
            loop: true,
            playbackSpeed: 1,
            autoStartCamera: false,
          },
        },
      },
      {
        id: 'e2',
        name: 'Main Camera 3D',
        tags: ['camera'],
        components: {
          transform: { x: 12, y: 20, h: 6, facing: 6 },
          [C3D.Transform3D]: makeTransform3D({ x: 12, y: 4.5, z: 20 }),
          [C3D.Camera3D]: makeCamera3D({ followMode: 'thirdPerson', targetTag: 'player', offsetX: 0, offsetY: 4.8, offsetZ: 7.5, lookAtHeight: 1.25, followHeading: false }),
        },
      },
      {
        id: 'e3',
        name: 'Smile Gate',
        tags: ['gate'],
        components: {
          transform: { x: 12, y: 9.5, h: 1, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: 12, y: LEVEL_HEIGHT_3D, z: 9.5 }),
          [C3D.Mesh3D]: makeMesh3D({
            shape: 'box',
            w: 3.2,
            h: 2.6,
            d: 0.45,
            material: { color: 0x6366f1, emissive: 0x312e81, emissiveIntensity: 0.35, roughness: 0.35, metalness: 0.4, opacity: 0.92, transparent: true, wireframe: false, doubleSided: false, flatShading: false, castShadow: true, receiveShadow: true },
          }),
          label: { text: 'Step on the green pad', color: 0xffffff, size: 15, bold: true, italic: false, underline: false, lift: 0.85, playOnly: true, bounded3D: true },
          bob3d: { amplitudeY: 0.04, speed: 1.8, liftOnSignal: 2.8, latch: true },
        },
      },
      {
        id: 'e4',
        name: 'Green pressure pad',
        tags: ['sensor'],
        components: {
          transform: { x: 12, y: 11.6, h: 0, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: 12, y: 0, z: 11.6 }),
          [C3D.Mesh3D]: makeMesh3D({ shape: 'cylinder', radius: 0.95, h: 0.12, material: { color: 0x22c55e, emissive: 0x16a34a, emissiveIntensity: 0.8, roughness: 0.3, metalness: 0.2, opacity: 1, transparent: false, wireframe: false, doubleSided: false, flatShading: false, castShadow: true, receiveShadow: true } }),
          [C3D.Collider3D]: makeCollider3D({ shape: 'box', w: 1.8, h: 2.5, d: 2, offsetY: 1.25, isTrigger: true }),
          triggerVolume3d: { filterTag: 'player', once: false, message: '' },
          mocapGestureTrigger: { gesture: 'smile', threshold: 0.42, holdSeconds: 0.1, message: '' },
        },
      },
      {
        id: 'e5',
        name: 'Floating Energy Crystal',
        tags: ['crystal'],
        components: {
          transform: { x: 12, y: 6.5, h: 2, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: 12, y: 1.6, z: 6.5 }),
          [C3D.Mesh3D]: makeMesh3D({
            shape: 'cone',
            radius: 0.55,
            h: 1.4,
            segments: 6,
            material: { color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 1.2, roughness: 0.15, metalness: 0.7, opacity: 1, transparent: false, wireframe: false, doubleSided: false, flatShading: true, castShadow: true, receiveShadow: false },
          }),
          [C3D.Light3D]: makeLight3D({ kind: 'point', color: 0x38bdf8, intensity: 4.5, distance: 14 }),
          [C3D.Particles3D]: makeParticles3D({ color: 0x38bdf8, endColor: 0xc084fc, rate: 22, speed: 1.4, gravity: 0.6 }),
          [C3D.Collider3D]: makeCollider3D({ shape: 'box', w: 2.6, h: 3, d: 2.6, isTrigger: true }),
          triggerVolume3d: { filterTag: 'player', once: false, message: '' },
          rotator3d: { speedX: 15, speedY: 95, speedZ: 0, requireSignal: false },
          bob3d: { amplitudeY: 0.28, speed: 2.6, liftOnSignal: 1.6 },
        },
      },
      {
        id: 'e6',
        name: 'Warm Plaza Torch',
        tags: ['light'],
        components: {
          transform: { x: 8, y: 12, h: 0, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: 8, y: 0, z: 12 }),
          [C3D.Mesh3D]: makeMesh3D({ shape: 'cylinder', radius: 0.22, h: 1.9, material: { color: 0x475569, emissive: 0x000000, emissiveIntensity: 0, roughness: 0.8, metalness: 0.2, opacity: 1, transparent: false, wireframe: false, doubleSided: false, flatShading: false, castShadow: true, receiveShadow: true } }),
          [C3D.Light3D]: makeLight3D({ kind: 'point', color: 0xfdba74, intensity: 4.0, distance: 15 }),
          [C3D.Particles3D]: makeParticles3D({ color: 0xf97316, endColor: 0xfef08a, rate: 16, size: 0.12, speed: 1.2, spread: 0.35, gravity: 0.4 }),
        },
      },
    ];

    const scene = {
      ...sceneFrom(map, entities),
      variables: [
        { name: 'courtyard_stage', value: 'pad' },
        { name: 'courtyard_complete', value: false },
      ],
      wires: [
        { id: 'w1', from: { entity: 'e4', output: 'triggered' }, to: { entity: 'e3', input: 'lift' } },
        { id: 'w2', from: { entity: 'e4', output: 'occupied' }, to: { entity: 'e3', input: 'lift' } },
      ],
      env3d: defaultEnvironment3D({
        enabled: true,
        skyColor: 0x13203d,
        horizonColor: 0x4d7cb8,
        groundColor: 0x1e293b,
        fogEnabled: true,
        fogColor: 0x3c5f8f,
        fogNear: 20,
        fogFar: 68,
        sunIntensity: 1.75,
        shadows: true,
      }),
    };

    scene.events.push(
      {
        id: 'courtyard-unlock',
        enabled: true,
        comment: 'Unlock gate and advance courtyard objective',
        mode: 'all',
        once: false,
        forEach: '',
        breakpoint: false,
        repeat: 1,
        conditions: [
          { type: 'variable', params: { name: 'courtyard_stage', op: '=', value: 'pad' }, negate: false },
          { type: 'signal', params: { who: 'id:e3', side: 'input', name: 'lift', state: 'on' }, negate: false },
        ],
        actions: [
          { type: 'setVariable', params: { name: 'courtyard_stage', op: 'set', value: 'gate_open' } },
          { type: 'setProperty', params: { who: 'id:e3', component: 'label', key: 'text', value: 'Climb the steps to the blue crystal' } },
          { type: 'emit', params: { name: 'courtyard-gate-open' } },
          { type: 'message', params: { text: 'Gate unlocked! Climb the steps to the blue crystal.' } },
        ],
        children: [],
      },
      {
        id: 'courtyard-complete',
        enabled: true,
        comment: 'Complete courtyard objective when reaching the crystal',
        mode: 'all',
        once: false,
        forEach: '',
        breakpoint: false,
        repeat: 1,
        conditions: [
          { type: 'variable', params: { name: 'courtyard_stage', op: '!=', value: 'complete' }, negate: false },
          { type: 'inTrigger3d', params: { trigger: 'id:e5', who: 'player' }, negate: false },
        ],
        actions: [
          { type: 'setVariable', params: { name: 'courtyard_stage', op: 'set', value: 'complete' } },
          { type: 'setVariable', params: { name: 'courtyard_complete', op: 'set', value: 'true' } },
          { type: 'setProperty', params: { who: 'id:e3', component: 'label', key: 'text', value: 'Crystal reached! Press Esc to edit' } },
          { type: 'emit', params: { name: 'courtyard-complete' } },
          { type: 'message', params: { text: 'Crystal reached! Press Esc to return to editing.' } },
        ],
        children: [],
      },
    );
    return {
      project: { ...baseProject(name, []), renderMode: '3d' as const },
      scene,
    };
  },
};

/** Nothing at all: a flat field and a camera. No player, no rules, no packs. Every genre starts from here. */
const empty: Template = {
  id: 'empty',
  name: 'Blank',
  description: 'A flat grass field. No player, no rules, nothing switched on: build any kind of game from here.',
  build(name) {
    const map = new TileMap(32, 32);
    map.fill(1, 0);
    return { project: baseProject(name, []), scene: sceneFrom(map, []) };
  },
};

const emptyIso: Template = {
  id: 'empty-iso',
  name: 'Action starter (a field and a player)',
  description: 'A flat grass field and a player who walks, runs and jumps, with no plugins switched on (add the ones the game needs in Project settings).',
  build(name) {
    const map = new TileMap(32, 32);
    map.fill(1, 0);
    return { project: baseProject(name), scene: sceneFrom(map, [playerEntity('e1', 16.5, 16.5)]) };
  },
};

const starterRoom: Template = {
  id: 'starter-room',
  name: '2D starter room',
  description: 'A small walled room with a raised platform, stairs, a pit and a crate: a tour of the world tools.',
  build(name) {
    const map = new TileMap(24, 24);
    for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) map.set(x, y, (x + y) % 2 === 0 ? 1 : 3, 0);
    for (let i = 0; i < 24; i++) {
      for (const [x, y] of [[i, 0], [i, 23], [0, i], [23, i]] as const) map.set(x, y, 5, 3);
    }
    for (let y = 4; y <= 9; y++) for (let x = 14; x <= 20; x++) map.set(x, y, 2, 2);
    map.set(17, 11, 2, 0);
    map.setSlope(17, 11, SLOPE.N, 'stairs');
    map.set(17, 10, 2, 1);
    map.setSlope(17, 10, SLOPE.N, 'stairs');
    for (let y = 14; y <= 16; y++) {
      for (let x = 5; x <= 7; x++) {
        map.set(x, y, 1, 0);
        map.setFlag(x, y, FLAG.PIT);
      }
    }
    return { project: baseProject(name), scene: sceneFrom(map, [playerEntity('e1', 8.5, 8.5), crateEntity('e2', 11.5, 12.5)]) };
  },
};

const puzzleDungeon: Template = {
  id: 'puzzle-dungeon',
  name: 'Puzzle dungeon (rooms)',
  description: 'Three stone rooms joined by doorways, ready for plates, gates and crates.',
  build(name) {
    const map = new TileMap(40, 20);
    map.fill(0, 0);
    const room = (x0: number, y0: number, w: number, h: number): void => {
      for (let y = y0 - 1; y <= y0 + h; y++) {
        for (let x = x0 - 1; x <= x0 + w; x++) {
          const wall = x === x0 - 1 || y === y0 - 1 || x === x0 + w || y === y0 + h;
          if (wall) map.set(x, y, 5, 3);
          else map.set(x, y, 2, 0);
        }
      }
    };
    room(2, 5, 8, 8);
    room(15, 5, 8, 8);
    room(28, 5, 8, 8);
    for (const [x0, x1] of [[10, 15], [23, 28]] as const) {
      for (let x = x0; x <= x1; x++) for (const y of [8, 9]) map.set(x, y, 2, 0);
    }
    return { project: baseProject(name), scene: sceneFrom(map, [playerEntity('e1', 5.5, 8.5)]) };
  },
};

/** 2.5D Side-Scroller starter: 2D Sprite Studio hero running & jumping across 3D platforms with real shadows & parallax! */
const sideScroller25d: Template = {
  id: 'side-scroller-25d',
  name: '2.5D side-scroller',
  description: 'A front-facing 2.5D platformer mixing crisp 2D Sprite Studio characters with 3D platforms, shadows, double-jump physics, and parallax depth.',
  build(name) {
    const map = new TileMap(36, 12);
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 36; x++) {
        map.set(x, y, y >= 5 && y <= 7 ? 2 : 1, 0);
      }
    }
    const entities: EntityData[] = [
      {
        id: 'e1',
        name: '2.5D Hero',
        tags: ['player'],
        components: {
          transform: { x: 4, y: 6, h: 0, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: 4, y: 0, z: 6 }),
          [C3D.Sprite3D]: makeSprite3D({ mode: 'card', height: 1.65, pixelArt: true, lit: true, castShadow: true }),
          [C3D.Collider3D]: makeCollider3D({ shape: 'box', w: 0.72, h: 1.5, d: 0.72, offsetY: 0.75 }),
          platformer25d: {
            speed: 6.5,
            runSpeed: 9.5,
            jumpSpeed: 9.6,
            gravity: 24,
            maxJumps: 2,
            coyoteTime: 0.12,
            jumpBuffer: 0.12,
            allowDepthMove: false,
            depthSpeed: 4,
            floorY: 0,
            autoFlipSprite: true,
            turnMesh3D: false,
            idleClip: 'idle',
            runClip: 'walk',
            jumpClip: 'jump',
            fallClip: 'fall',
            mocapJump: true,
          },
        },
      },
      {
        id: 'e2',
        name: 'Side-Scroller Camera',
        tags: ['camera'],
        components: {
          transform: { x: 4, y: 18, h: 4, facing: 0 },
          [C3D.Transform3D]: makeTransform3D({ x: 4, y: 2.5, z: 18 }),
          [C3D.Camera3D]: makeCamera3D({
            projection: 'perspective',
            fov: 45,
            followMode: 'sideScroller',
            targetTag: 'player',
            offsetX: 0,
            offsetY: 2.2,
            offsetZ: 12.5,
            lookAtHeight: 1.3,
            lookAhead: 1.5,
            smoothing: 7,
            springArmCollision: false,
          }),
        },
      },
      // 3D floating platforms to jump across
      ...[
        { id: 'e3', name: 'Platform 1', x: 9.5, y: 1.6, w: 3.4 },
        { id: 'e4', name: 'Platform 2', x: 15.0, y: 3.1, w: 3.8 },
        { id: 'e5', name: 'Platform 3', x: 21.5, y: 2.0, w: 4.0 },
        { id: 'e6', name: 'High Ledge', x: 27.5, y: 3.8, w: 4.5 },
      ].map((p) => ({
        id: p.id,
        name: p.name,
        tags: ['platform'],
        components: {
          transform: { x: p.x, y: 6, h: p.y / LEVEL_HEIGHT_3D, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: p.x, y: p.y, z: 6 }),
          [C3D.Mesh3D]: makeMesh3D({ shape: 'box', w: p.w, h: 0.55, d: 2.2, material: { color: 0x3b82f6, emissive: 0x000000, emissiveIntensity: 0, roughness: 0.65, metalness: 0.1, opacity: 1, transparent: false, wireframe: false, doubleSided: false, flatShading: false, castShadow: true, receiveShadow: true } }),
          [C3D.Collider3D]: makeCollider3D({ shape: 'box', w: p.w, h: 0.55, d: 2.2, offsetY: 0.275 }),
        },
      })),
      {
        id: 'e7',
        name: 'Backdrop Pillar (Parallax)',
        tags: ['scenery'],
        components: {
          transform: { x: 14, y: 1, h: 0, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: 14, y: 0, z: 1.5 }),
          [C3D.Mesh3D]: makeMesh3D({ shape: 'box', w: 3.5, h: 9, d: 2, material: { color: 0x334155, emissive: 0x0f172a, emissiveIntensity: 0.2, roughness: 0.9, metalness: 0.05, opacity: 1, transparent: false, wireframe: false, doubleSided: false, flatShading: false, castShadow: false, receiveShadow: true } }),
          parallaxLayer3d: { parallaxX: 0.35, parallaxY: 0.1 },
        },
      },
    ];
    const scene = sceneFrom(map, entities);
    scene.env3d = defaultEnvironment3D({ skyColor: 0x0f172a, horizonColor: 0x38bdf8, groundColor: 0x1e293b, fogNear: 24, fogFar: 90 });
    return { project: { ...baseProject(name), renderMode: '3d' }, scene };
  },
};

/** Non-Isometric Top-Down / HD-2D Hybrid starter (Octopath Traveler / Zelda / Cult of the Lamb style). */
const hd2dTopDown: Template = {
  id: 'hd2d-top-down',
  name: '2.5D top-down',
  description: 'A non-isometric top-down / HD-2D world combining 2D Sprite Studio billboards with real 3D lighting, shadows, Bloom, and 3D buildings.',
  build(name) {
    const map = new TileMap(22, 22);
    for (let y = 0; y < 22; y++) {
      for (let x = 0; x < 22; x++) {
        const edge = x === 0 || y === 0 || x === 21 || y === 21;
        map.set(x, y, edge ? 5 : (x + y) % 2 === 0 ? 1 : 3, edge ? 2 : 0);
      }
    }
    const entities: EntityData[] = [
      {
        id: 'e1',
        name: 'HD-2D Hero',
        tags: ['player'],
        components: {
          transform: { x: 11, y: 12, h: 0, facing: 4 },
          [C3D.Transform3D]: makeTransform3D({ x: 11, y: 0, z: 12 }),
          [C3D.Sprite3D]: makeSprite3D({ mode: 'billboardY', height: 1.6, pixelArt: true, lit: true, castShadow: true }),
          [C3D.Collider3D]: makeCollider3D({ shape: 'capsule', radius: 0.36, height: 1.5, offsetY: 0.75 }),
          topDown25d: { speed: 5.5, runSpeed: 8.5, jumpSpeed: 6.5, gravity: 20, floorY: 0, autoFlipSprite: true, idleClip: 'idle', walkClip: 'walk', runClip: 'run' },
        },
      },
      {
        id: 'e2',
        name: 'HD-2D Camera',
        tags: ['camera'],
        components: {
          transform: { x: 11, y: 20, h: 10, facing: 0 },
          [C3D.Transform3D]: makeTransform3D({ x: 11, y: 7.5, z: 20 }),
          [C3D.Camera3D]: makeCamera3D({
            projection: 'perspective',
            fov: 42,
            followMode: 'hd2d',
            targetTag: 'player',
            offsetX: 0,
            offsetY: 7.5,
            offsetZ: 10.5,
            lookAtHeight: 0.9,
            smoothing: 8,
            springArmCollision: false,
          }),
        },
      },
      {
        id: 'e3',
        name: 'Glowing Lamp Post',
        tags: ['prop'],
        components: {
          transform: { x: 8, y: 9, h: 0, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: 8, y: 0, z: 9 }),
          [C3D.Mesh3D]: makeMesh3D({ shape: 'cylinder', radius: 0.25, h: 1.4, material: { color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 1.6, roughness: 0.3, metalness: 0.2, opacity: 1, transparent: false, wireframe: false, doubleSided: false, flatShading: false, castShadow: true, receiveShadow: true } }),
          [C3D.Light3D]: makeLight3D({ kind: 'point', color: 0xffc875, intensity: 4.5, distance: 12, castShadow: false }),
          [C3D.Collider3D]: makeCollider3D({ shape: 'cylinder', radius: 0.3, height: 1.4, offsetY: 0.7 }),
        },
      },
    ];
    const scene = sceneFrom(map, entities);
    scene.env3d = defaultEnvironment3D({
      skyColor: 0x111827,
      horizonColor: 0x4c1d95,
      groundColor: 0x1e293b,
      sunIntensity: 1.25,
      postProcess: { enabled: true, bloomEnabled: true, bloomStrength: 0.45, bloomRadius: 0.35, bloomThreshold: 0.8, vignette: 0.22, saturation: 1.08, contrast: 1.04, chromaticAberration: 0 },
    });
    return { project: { ...baseProject(name), renderMode: '3d' }, scene };
  },
};

/** The starters: the plain ones, then those the plugins bring (they are listed whether or not the plugin is on in the project that is open). */
export function listTemplates(): Template[] {
  return [world3dMocap, sideScroller25d, hd2dTopDown, desertRally, empty, emptyIso, starterRoom, puzzleDungeon, ...allPluginTemplates()];
}

export function templateById(id: string): Template {
  return listTemplates().find((t) => t.id === id) ?? empty;
}
