import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Simulation } from '../core/simulation';
import { CURRENT_SCHEMA_VERSION } from '../project/schema';
import { loadScene, tileMapToRows } from '../project/scene';
import { applySave, parseSave, serializeGame } from '../story/save';
import { TileMap } from '../tilemap/tilemap';
import { DirtPainter3D, patchDirtShader, type DirtUniforms } from './dirt-material3d';
import { DIRT3D, dirtGroundAt, dirtSystem3D, makeDirt3D, nextDirt, type Dirt3D } from './dirt3d';
import { Renderer3D, sceneLook3d } from './renderer3d';
import { sampleTerrainHeight3D, stepPhysics3D } from './physics3d';
import { attachVehicle3D, driveVehicles3D, setVehicleInput3D } from './vehicle3d';
import { C3D, defaultEnvironment3D, defaultTerrain3D, makeCollider3D, makeMaterial3D, makeMesh3D, makeTransform3D, type Environment3D, type Terrain3D, type Transform3D } from './types';

const env = (change: Record<string, unknown> = {}): Environment3D =>
  defaultEnvironment3D({
    terrain: { enabled: true, width: 256, depth: 256, segments: 8, offsetX: 0, offsetZ: 0, baseY: 0, surface: 'sand' } as Terrain3D,
    ...change,
  });

function game(environment: Environment3D = env(), extra: { id: string; tags?: string[]; components: Record<string, unknown> }[] = [], dirt: Partial<Dirt3D> = {}, system = true): Simulation {
  const map = new TileMap(4, 4);
  const sim = new Simulation();
  loadScene(sim, {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    name: 'T',
    map: tileMapToRows(map),
    entities: [
      { id: 'car', name: 'Car', tags: ['player'], components: { transform: { x: 1, y: 1, h: 0, facing: 2 }, [C3D.Transform3D]: makeTransform3D({ x: 0, y: 0, z: 0 }), [DIRT3D]: makeDirt3D({ fullAfter: 100, ...dirt }) } },
      ...extra.map((e) => ({ name: e.id, tags: e.tags ?? [], ...e, components: { transform: { x: 1, y: 1, h: 0, facing: 2 }, ...e.components } })),
    ],
    env3d: environment,
    regions: [],
    wires: [],
    variables: [],
    events: [],
  } as never, { scene: 'scenes/main.scene.json' });
  if (system) sim.addSystem('dirt', dirtSystem3D, 'gameplay');
  return sim;
}

const car = (sim: Simulation) => sim.world.withTag('player')[0]!;
const amount = (sim: Simulation): number => car(sim).get<Dirt3D>(DIRT3D)!.amount;

/** Move the car east at `speed` metres a second for `seconds`. */
function drive(sim: Simulation, seconds: number, speed = 8): void {
  for (let i = 0; i < seconds * 60; i++) {
    car(sim).get<Transform3D>(C3D.Transform3D)!.x += speed / 60;
    sim.step();
  }
}

describe('dirt: the ground', () => {
  it('knows sand and dirt terrain, and not rock or thin air', () => {
    expect(dirtGroundAt(0, 0, 0, env())).toBe('sand');
    expect(dirtGroundAt(0, 2, 0, env())).toBeNull(); // in the air
    expect(dirtGroundAt(0, -0.4, 0, env())).toBe('sand'); // settled into the drawn ground
    expect(dirtGroundAt(0, 0, 0, env({ terrain: { ...env().terrain!, surface: 'rock' } }))).toBeNull();
    expect(dirtGroundAt(0, 0, 0, undefined)).toBeNull();
  });

  it('knows water, and puts it before the sand under it', () => {
    const wet = env({ water: { enabled: true, levelY: 0.5, width: 10, depth: 10 } });
    expect(dirtGroundAt(0, 0, 0, wet)).toBe('water');
    expect(dirtGroundAt(20, 0, 0, wet)).toBe('sand'); // beyond the pool
  });

  it('knows zones by tag or material surface', () => {
    const sim = game(env({ terrain: undefined }), [
      { id: 'bog', tags: ['mud'], components: { [C3D.Transform3D]: makeTransform3D({ x: 10 }), [C3D.Collider3D]: makeCollider3D({ shape: 'box', w: 4, h: 2, d: 4, isTrigger: true }) } },
      { id: 'road', components: { [C3D.Transform3D]: makeTransform3D({ x: 30, y: -0.5 }), [C3D.Mesh3D]: makeMesh3D({ shape: 'box', material: makeMaterial3D({ surface: 'dirt' }) }), [C3D.Collider3D]: makeCollider3D({ shape: 'box', w: 6, h: 1, d: 6, offsetY: 0 }) } },
    ]);
    drive(sim, 0.5, 4); // 2 m from x = 0: on nothing
    expect(amount(sim)).toBe(0);
    const t = car(sim).get<Transform3D>(C3D.Transform3D)!;
    t.x = 9;
    drive(sim, 0.5, 4);
    const inMud = amount(sim);
    expect(inMud).toBeGreaterThan(0.02);
    t.x = 29;
    drive(sim, 0.5, 4);
    const onRoad = amount(sim) - inMud;
    expect(onRoad).toBeGreaterThan(0);
    expect(inMud).toBeGreaterThan(onRoad * 1.5); // mud dirties faster than a dirt road
  });
});

describe('dirt: driving, washing and keeping it', () => {
  it('rises with the distance driven, faster at speed, and stops at 1', () => {
    const slow = game();
    drive(slow, 4, 4); // 16 m
    const fast = game();
    drive(fast, 1, 16); // the same 16 m
    expect(amount(slow)).toBeGreaterThan(0.08);
    expect(amount(fast)).toBeGreaterThan(amount(slow) * 1.5);
    drive(fast, 6, 16);
    expect(amount(fast)).toBe(1);
  });

  it('does not rise while standing still, when it does not collect, or on a jump elsewhere', () => {
    const still = game();
    for (let i = 0; i < 120; i++) still.step();
    car(still).get<Transform3D>(C3D.Transform3D)!.x = 25; // put there, not driven
    still.step();
    expect(amount(still)).toBe(0);
    const tidy = game(env(), [], { collects: false });
    drive(tidy, 2);
    expect(amount(tidy)).toBe(0);
  });

  it('washes off in water and, more slowly, in rain; also rain a script turns on', () => {
    const wet = game(env({ water: { enabled: true, levelY: 0.5, width: 64, depth: 64 } }), [], { amount: 1 });
    drive(wet, 2, 2);
    expect(amount(wet)).toBeCloseTo(0.5, 2);
    const rain = game(env({ rain: { enabled: true } }), [], { amount: 1 });
    drive(rain, 2);
    expect(amount(rain)).toBeCloseTo(0.9, 2);
    const storm = game(env(), [], { amount: 1 });
    try {
      sceneLook3d.set({ rain: { enabled: true } } as never);
      drive(storm, 2);
    } finally {
      sceneLook3d.set(null);
    }
    expect(amount(storm)).toBeCloseTo(0.9, 2);
    const sealed = game(env({ rain: { enabled: true } }), [], { amount: 1, washes: false, collects: false });
    drive(sealed, 2);
    expect(amount(sealed)).toBe(1);
  });

  it('is pure about one step', () => {
    expect(nextDirt(makeDirt3D({ amount: 0.5, fullAfter: 100 }), 'mud', false, 1, 1)).toBeCloseTo(0.5 + 0.025 * 0.5625, 5);
    expect(nextDirt(makeDirt3D({ amount: 0.5 }), null, false, 1, 1)).toBe(0.5);
    expect(nextDirt(makeDirt3D({ amount: 0.01 }), 'water', false, 0, 1)).toBe(0);
  });

  it('is kept by saved games, and put on a player who had none', () => {
    const sim = game();
    drive(sim, 3);
    const had = amount(sim);
    const save = parseSave(JSON.stringify(serializeGame(sim, { stamp: '' })));
    expect(save.player?.dirt).toBeCloseTo(had, 10);
    const again = game();
    applySave(again, save);
    expect(amount(again)).toBeCloseTo(had, 10);
    const bare = game();
    car(bare).remove(DIRT3D);
    applySave(bare, save);
    expect(amount(bare)).toBeCloseTo(had, 10);
    // an old save, without it, leaves the scene's own
    const old = { ...save, player: { ...save.player!, dirt: undefined } };
    const kept = game(env(), [], { amount: 0.25 });
    applySave(kept, old);
    expect(amount(kept)).toBe(0.25);
  });
});

/** A loaded model of one box whose material carries a mask. */
function model(mask: number | null) {
  const material = new THREE.MeshStandardMaterial();
  if (mask !== null) material.userData.tilewrightDirt = { version: 1, mask };
  const root = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(), material));
  const texture = new THREE.Texture();
  const asked: number[] = [];
  const gltf = { parser: { getDependency: (_type: string, index: number) => (asked.push(index), Promise.resolve(texture)) } };
  return { material, root, gltf, texture, asked };
}

/** What the material's hook does to three's own standard shader. */
function compiled(material: THREE.Material) {
  const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} as Record<string, { value: unknown }> };
  material.onBeforeCompile(shader as never, null as never);
  return shader;
}

describe('dirt: on screen', () => {
  it('adds every part of the dirt to three’s standard shader', () => {
    const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
    patchDirtShader(shader, { twDirt: { value: 0 } } as unknown as DirtUniforms);
    expect(shader.vertexShader).toContain('vTwDirtUv = uv;');
    for (const part of ['diffuseColor.rgb = mix', 'roughnessFactor = mix', 'normal = normalize(abs(twDet)', 'totalEmissiveRadiance *= 1.0', 'material.clearcoat *=']) expect(shader.fragmentShader).toContain(part);
    // the colour is changed after the model's own colour is read, and every change is behind "is it dirty at all"
    expect(shader.fragmentShader.indexOf('diffuseColor.rgb = mix')).toBeGreaterThan(shader.fragmentShader.indexOf('#include <color_fragment>'));
    expect(shader.fragmentShader.match(/if \(twDirt > 0\.0\)/g)).toHaveLength(5);
  });

  it('leaves a model alone until its object has the Dirt part, then follows its amount', async () => {
    const sim = game();
    const e = car(sim);
    const { material, root, gltf, texture, asked } = model(2);
    const untouched = material.onBeforeCompile;
    const painter = new DirtPainter3D();
    e.remove(DIRT3D);
    painter.add(e.id, gltf, root);
    painter.sync(sim.world, sim.runtime.ids);
    expect(asked).toEqual([2]);
    expect(material.onBeforeCompile).toBe(untouched);
    e.set(DIRT3D, makeDirt3D({ amount: 0.6 }));
    await Promise.resolve();
    painter.sync(sim.world, sim.runtime.ids);
    const uniforms = compiled(material).uniforms;
    expect(uniforms.twDirt!.value).toBe(0.6);
    expect(uniforms.twDirtMask!.value).toBe(texture);
    // something else that replaces the material's hook is wrapped again, not lost
    let other = 0;
    material.onBeforeCompile = () => void other++;
    painter.sync(sim.world, sim.runtime.ids);
    expect(compiled(material).uniforms.twDirt!.value).toBe(0.6);
    expect(other).toBe(1);
    e.remove(DIRT3D);
    painter.sync(sim.world, sim.runtime.ids);
    expect(uniforms.twDirt!.value).toBe(0);
  });

  it('gives a part the dirt of the vehicle it is in, and ignores models without a mask', () => {
    const sim = game(env(), [{ id: 'hood', components: { [C3D.Transform3D]: makeTransform3D({ parent: 'car' }) } }], { amount: 0.3 });
    const hood = sim.world.get(sim.runtime.ids.get('hood')!)!;
    const painter = new DirtPainter3D();
    const part = model(0);
    painter.add(hood.id, part.gltf, part.root);
    const plain = model(null);
    const before = plain.material.onBeforeCompile;
    painter.add(car(sim).id, plain.gltf, plain.root);
    painter.sync(sim.world, sim.runtime.ids);
    expect(compiled(part.material).uniforms.twDirt!.value).toBe(0.3);
    expect(plain.material.onBeforeCompile).toBe(before);
    expect(plain.asked).toEqual([]);
  });
});

describe('dirt: vehicles ride clear of the ground, so their wheels say what they drive on', () => {
  /** A vehicle on flat ground under the real physics, with its dirt system after it, as in a game. */
  function drivingGame(preset: 'buggy' | 'rally' | 'truck', environment: Environment3D) {
    const sim = game(environment, [], {}, false);
    const car3d = car(sim);
    Object.assign(car3d.require<Transform3D>(C3D.Transform3D), { x: 0, y: 0.3, z: 0 });
    attachVehicle3D(car3d, preset);
    sim.addSystem('physics3d', (ctx) => {
      driveVehicles3D(ctx.world.all(), ctx.input);
      stepPhysics3D({ world: ctx.world, map: null, terrain: environment.terrain }, ctx.dt);
    }, 'gameplay');
    sim.addSystem('dirt', dirtSystem3D, 'gameplay');
    const run = (seconds: number, throttle = 0): void => {
      setVehicleInput3D(car3d, { throttle });
      for (let i = 0; i < seconds * 60; i++) sim.step();
    };
    run(2);
    return { sim, car3d, run };
  }
  const flat = (more: Record<string, unknown> = {}) => env({ terrain: defaultTerrain3D({ enabled: true, width: 256, depth: 256, segments: 8, heights: new Array<number>(81).fill(0), offsetX: 0, offsetZ: 0, baseY: 0, surface: 'sand' }), ...more });

  it.each(['buggy', 'rally', 'truck'] as const)('%s gets dirty driving on sand', (preset) => {
    const { sim, run } = drivingGame(preset, flat());
    const before = amount(sim);
    run(3, 1);
    expect(amount(sim)).toBeGreaterThan(before + 0.05);
  });

  it('gets dirty straddling a ditch: the wheels are on the sand, the ground under its body is far below', () => {
    // a narrow ditch along the way it drives, between the wheels
    const heights = Array.from({ length: 65 * 65 }, (_, i) => (i % 65 === 32 ? -0.8 : 0));
    const terrain = defaultTerrain3D({ enabled: true, width: 32, depth: 256, segments: 64, heights, offsetX: 0, offsetZ: 100, baseY: 0, surface: 'sand' });
    expect(sampleTerrainHeight3D(0, 0, terrain)).toBeCloseTo(-0.8);
    const { sim, car3d, run } = drivingGame('buggy', env({ terrain }));
    expect(car3d.require<Transform3D>(C3D.Transform3D).y).toBeGreaterThan(-0.2); // (held up by its wheels)
    const before = amount(sim);
    run(3, 0.6);
    expect(amount(sim)).toBeGreaterThan(before + 0.05);
  });

  it('washes a buggy that stands wheel-deep in water, though its body is above it', () => {
    const { sim, car3d, run } = drivingGame('buggy', flat({ water: { enabled: true, levelY: 0.2, width: 200, depth: 200 } }));
    car3d.require<Dirt3D>(DIRT3D).amount = 0.8;
    run(2, 0.4);
    expect(amount(sim)).toBeLessThan(0.5);
  });

  it.each(['buggy', 'truck'] as const)('%s standing still stays clean, however long, though its springs never quite settle', (preset) => {
    const { sim, run } = drivingGame(preset, flat());
    car(sim).require<Dirt3D>(DIRT3D).amount = 0;
    run(30);
    expect(amount(sim)).toBe(0);
  });

  it('knows nothing of the ground while it flies', () => {
    const { sim, car3d, run } = drivingGame('buggy', flat());
    Object.assign(car3d.require<Transform3D>(C3D.Transform3D), { y: 20 });
    run(0.1);
    const before = amount(sim);
    car3d.require<Transform3D>(C3D.Transform3D).x += 0.5;
    run(0.2);
    expect(amount(sim)).toBe(before);
  });
});

describe('dirt: letting go of a model', () => {
  const painted = () => {
    const material = new THREE.MeshStandardMaterial();
    material.userData.tilewrightDirt = { version: 1, mask: 0 };
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    let arrive!: (texture: THREE.Texture) => void;
    const mask = new Promise<THREE.Texture>((resolve) => (arrive = resolve));
    return { root, gltf: { parser: { getDependency: () => mask } }, arrive };
  };

  it.each(['the object goes', 'the painter goes', 'another model comes'])('throws away a mask that arrives after %s', async (how) => {
    const painter = new DirtPainter3D();
    const { root, gltf, arrive } = painted();
    painter.add(1, gltf, root);
    if (how === 'the object goes') painter.remove(1);
    else if (how === 'the painter goes') painter.dispose();
    else painter.add(1, {}, new THREE.Group());
    const texture = new THREE.Texture();
    const freed = vi.fn();
    texture.addEventListener('dispose', freed);
    arrive(texture);
    await Promise.resolve();
    expect(freed).toHaveBeenCalledTimes(1);
  });

  it('frees the masks of a model in use when the painter goes', async () => {
    const painter = new DirtPainter3D();
    const { root, gltf, arrive } = painted();
    painter.add(1, gltf, root);
    const texture = new THREE.Texture();
    const freed = vi.fn();
    texture.addEventListener('dispose', freed);
    arrive(texture);
    await Promise.resolve();
    expect(freed).not.toHaveBeenCalled();
    painter.dispose();
    expect(freed).toHaveBeenCalledTimes(1);
  });

  it('happens whenever the renderer drops what it drew for an object', () => {
    const remove = vi.fn();
    const clearVisual = (Renderer3D.prototype as unknown as { clearVisual(this: unknown, node: unknown): void }).clearVisual;
    clearVisual.call({ dirt: { remove } }, { id: 7, group: new THREE.Group() });
    expect(remove).toHaveBeenCalledWith(7);
  });

  it('safely ignores stale out-of-bounds dirt mask indices without aborting model load', () => {
    const painter = new DirtPainter3D();
    const material = new THREE.MeshStandardMaterial();
    material.userData.tilewrightDirt = { version: 1, mask: 21 };
    const root = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    const getDependency = vi.fn(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'extensions')");
    });
    // Out of bounds against json.textures -> skipped before calling getDependency
    expect(() => painter.add(1, { parser: { json: { textures: [{}, {}, {}, {}] }, getDependency } }, root)).not.toThrow();
    expect(getDependency).not.toHaveBeenCalled();
    // Even without json.textures, synchronous throw from getDependency is caught cleanly
    expect(() => painter.add(2, { parser: { getDependency } }, root)).not.toThrow();
    expect(getDependency).toHaveBeenCalledTimes(1);
  });
});

describe('dirt: loading a save that says nothing about it', () => {
  it('cleans what was dirtied since, back to how the scene starts the player', () => {
    const sim = game();
    car(sim).components.delete(DIRT3D);
    const save = parseSave(JSON.stringify(serializeGame(sim)));
    expect(save.player!.dirt).toBeUndefined();
    car(sim).set(DIRT3D, makeDirt3D({ amount: 0.9 }));
    applySave(sim, save);
    expect(amount(sim)).toBe(0);
  });

  it('keeps the dirt a scene starts the player with, for a save made before dirt', () => {
    const sim = game(env(), [], { amount: 0.4 });
    const save = parseSave(JSON.stringify(serializeGame(sim)));
    delete save.player!.dirt;
    car(sim).get<Dirt3D>(DIRT3D)!.amount = 0.9;
    applySave(sim, save);
    expect(amount(sim)).toBe(0.4);
  });
});
