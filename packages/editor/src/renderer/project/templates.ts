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
  makeLight3D,
  makeMesh3D,
  makeParticles3D,
  makeTransform3D,
  type EntityData,
} from '@tilewright/runtime';

export type Template = TemplateDef;

/** Showcase 3D + AI Face & Body Mocap starter world: ready to play & drive with your webcam! */
const world3dMocap: Template = {
  id: 'world-3d-mocap',
  name: '3D World + AI Face & Body Mocap',
  description: 'A lit 3D courtyard with a Mocap-ready 3D Hero, a Smile-Activated Magic Gate, a Wave-Activated Floating Crystal, dynamic lights, and 3D camera — ready for webcam tracking or recorded mocap clips!',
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
          [C3D.Transform3D]: makeTransform3D({ x: 12, y: 0, z: 14, ry: 0 }),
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
          [C3D.Camera3D]: makeCamera3D({ followMode: 'thirdPerson', targetTag: 'player', offsetX: 0, offsetY: 4.8, offsetZ: 7.5, lookAtHeight: 1.25 }),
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
          label: { text: 'Smile on camera to open!', color: 0x7dd3fc, size: 13, bold: true, italic: false, underline: false, lift: 1.1 },
          bob3d: { amplitudeY: 0.04, speed: 1.8, liftOnSignal: 2.8 },
        },
      },
      {
        id: 'e4',
        name: 'Smile Gesture Sensor',
        tags: ['sensor'],
        components: {
          transform: { x: 10, y: 11, h: 0, facing: 2 },
          [C3D.Transform3D]: makeTransform3D({ x: 10, y: 0, z: 11 }),
          [C3D.Mesh3D]: makeMesh3D({ shape: 'cylinder', radius: 0.35, h: 0.2, material: { color: 0x22c55e, emissive: 0x16a34a, emissiveIntensity: 0.8, roughness: 0.3, metalness: 0.2, opacity: 1, transparent: false, wireframe: false, doubleSided: false, flatShading: false, castShadow: true, receiveShadow: true } }),
          mocapGestureTrigger: { gesture: 'smile', threshold: 0.42, holdSeconds: 0.1, message: 'You smiled! The Magic Gate opens!' },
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
      wires: [{ id: 'w1', from: { entity: 'e4', output: 'triggered' }, to: { entity: 'e3', input: 'lift' } }],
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

    return {
      project: { ...baseProject(name, []), renderMode: '3d' as const },
      scene,
    };
  },
};

/** Nothing at all: a flat field and a camera. No player, no rules, no packs. Every genre starts from here. */
const empty: Template = {
  id: 'empty',
  name: 'Empty (nothing in it)',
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
  name: 'Starter room (heights)',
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

/** The starters: the plain ones, then those the plugins bring (they are listed whether or not the plugin is on in the project that is open). */
export function listTemplates(): Template[] {
  return [world3dMocap, empty, emptyIso, starterRoom, puzzleDungeon, ...allPluginTemplates()];
}

export function templateById(id: string): Template {
  return listTemplates().find((t) => t.id === id) ?? empty;
}
