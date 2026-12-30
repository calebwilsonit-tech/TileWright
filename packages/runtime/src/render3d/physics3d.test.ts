import { describe, expect, it } from 'vitest';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { World } from '../scene/world';
import { EventBus } from '../core/events';
import { TileMap } from '../tilemap/tilemap';
import { expandEntities, extractPrefab } from '../project/prefab';
import { newSprite } from '../sprites';
import { bakeSpriteFrameTexture } from './sprite3d';
import { InflatedSpriteAvatar, makeDemoSpriteRigImage } from './sprite-to-3d';
import {
  C3D,
  defaultTerrain3D,
  makeBody3D,
  makeBoneSocket3D,
  makeCollider3D,
  makeMesh3D,
  makeTransform3D,
} from './types';
import {
  applyImpulse3D,
  moveAndSlide3D,
  physics3dState,
  raycast3D,
  resolveSpringArm3D,
  sampleTerrainHeight3D,
  stepPhysics3D,
} from './physics3d';
import { NavMesh3D } from './nav3d';
import { SpatialAudio3D } from './audio3d';
import { solveFootPlantIK, solveHeadLookAtIK, solveTwoBoneIK } from './ik3d';
import { blendMocapPoses } from '../mocap/player';
import { MocapHub } from '../mocap/hub';
import { keyframesToMocapClip, POSE_PRESETS } from '../mocap/poses';

describe('3D Physics, NavMesh, Spatial Audio, IK & Crossfade', () => {
  it('simulates dynamic Body3D gravity, ground landing, bounce, and impulse', () => {
    const world = new World();
    const ball = world.spawn();
    ball.set(C3D.Transform3D, makeTransform3D({ x: 4, y: 5, z: 4 }));
    ball.set(C3D.Body3D, makeBody3D({ mode: 'dynamic', mass: 1, bounciness: 0.6 }));
    ball.set(C3D.Collider3D, makeCollider3D({ shape: 'sphere', radius: 0.5, offsetY: 0.5 }));

    for (let i = 0; i < 120; i++) {
      stepPhysics3D({ world }, 1 / 60);
    }

    const t3 = ball.require(C3D.Transform3D) as ReturnType<typeof makeTransform3D>;
    const b3 = ball.require(C3D.Body3D) as ReturnType<typeof makeBody3D>;
    expect(t3.y).toBeGreaterThanOrEqual(0);
    expect(t3.y).toBeLessThan(1.5);

    // Apply upward impulse and verify ball launches upward
    applyImpulse3D(ball, 0, 10, 0);
    expect(b3.vy ?? 0).toBeGreaterThan(5);
  });

  it('blocks walking through static Collider3D walls with moveAndSlide3D', () => {
    const world = new World();
    const wall = world.spawn();
    wall.set(C3D.Transform3D, makeTransform3D({ x: 3, y: 0, z: 0 }));
    wall.set(C3D.Collider3D, makeCollider3D({ shape: 'box', w: 1, h: 3, d: 6, offsetY: 1.5 }));

    const player = world.spawn();
    player.set(C3D.Transform3D, makeTransform3D({ x: 1.8, y: 0, z: 0 }));
    player.set(C3D.Collider3D, makeCollider3D({ shape: 'capsule', radius: 0.4, height: 1.75, offsetY: 0.875 }));

    // Try walking straight into wall (+X) and slightly diagonally (+Z)
    const res = moveAndSlide3D({ world }, player, 1.5, 0, 0.8);
    const t3 = player.require(C3D.Transform3D) as ReturnType<typeof makeTransform3D>;
    expect(res.hitWall).toBe(true);
    expect(t3.x).toBeLessThanOrEqual(2.11); // Stopped at wall front face (3 - 0.5 - 0.4 = 2.1)
    expect(t3.z).toBeCloseTo(0.8, 2); // Slid smoothly along Z!
  });

  it('fires 3D trigger volume enter/stay/exit events without blocking movement', () => {
    physics3dState.reset();
    const world = new World();
    const events = new EventBus();
    const seen: string[] = [];
    events.on('trigger3d-enter', () => seen.push('enter'));
    events.on('trigger3d-stay', () => seen.push('stay'));
    events.on('trigger3d-exit', () => seen.push('exit'));

    const zone = world.spawn();
    zone.set(C3D.Transform3D, makeTransform3D({ x: 5, y: 0, z: 5 }));
    zone.set(C3D.Collider3D, makeCollider3D({ shape: 'box', w: 2, h: 2, d: 2, offsetY: 1, isTrigger: true }));

    const hero = world.spawn();
    hero.set(C3D.Transform3D, makeTransform3D({ x: 3, y: 0, z: 5 }));
    hero.set(C3D.Collider3D, makeCollider3D({ shape: 'capsule', radius: 0.4, height: 1.7, offsetY: 0.85 }));

    // Walking into the trigger must not block character movement or spring-arm camera probes
    const slide = moveAndSlide3D({ world }, hero, 2, 0, 0);
    expect(slide.hitWall).toBe(false);
    expect((hero.require(C3D.Transform3D) as ReturnType<typeof makeTransform3D>).x).toBeCloseTo(5, 2);
    const camPos = resolveSpringArm3D({ world }, { x: 2, y: 1, z: 5 }, { x: 8, y: 1, z: 5 }, { radius: 0.3, excludeEntityId: hero.id });
    expect(camPos.x).toBeCloseTo(8, 2);

    stepPhysics3D({ world, events }, 1 / 60);
    stepPhysics3D({ world, events }, 1 / 60);
    expect(physics3dState.getEntitiesInTrigger(zone.id)).toContain(hero.id);

    // Move hero outside trigger zone
    (hero.require(C3D.Transform3D) as ReturnType<typeof makeTransform3D>).x = 12;
    stepPhysics3D({ world, events }, 1 / 60);

    expect(seen).toEqual(['enter', 'stay', 'exit']);
  });

  it('performs gameplay raycast3D against entity colliders and resolves spring-arm camera collisions', () => {
    const world = new World();
    const target = world.spawn({ tags: ['enemy'] });
    target.set(C3D.Transform3D, makeTransform3D({ x: 0, y: 0, z: 6 }));
    target.set(C3D.Collider3D, makeCollider3D({ shape: 'box', w: 2, h: 2, d: 1, offsetY: 1 }));

    const hit = raycast3D({ world }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, { maxDistance: 20 });
    expect(hit).not.toBeNull();
    expect(hit!.kind).toBe('entity');
    expect(hit!.entityId).toBe(target.id);
    expect(hit!.distance).toBeCloseTo(5.5, 2);

    // Spring-arm probe from pivot (0,1,0) to camera (0,1,10) must pull camera in front of wall at z=5.5
    const camPos = resolveSpringArm3D({ world }, { x: 0, y: 1, z: 0 }, { x: 0, y: 1, z: 10 }, { radius: 0.3 });
    expect(camPos.z).toBeCloseTo(5.2, 2);
  });

  it('samples smooth bilinear height from Terrain3D heightmap', () => {
    const seg = 8;
    const heights = new Array((seg + 1) * (seg + 1)).fill(0);
    heights[4 * (seg + 1) + 4] = 4; // peak at center
    const terrain = defaultTerrain3D({ enabled: true, width: 16, depth: 16, segments: seg, offsetX: 0, offsetZ: 0, baseY: 0, heights });
    expect(sampleTerrainHeight3D(0, 0, terrain)).toBeCloseTo(4, 2);
    expect(sampleTerrainHeight3D(1, 0, terrain)).toBeCloseTo(2, 2);
    expect(sampleTerrainHeight3D(100, 100, terrain)).toBeNull();
  });

  it('builds a 3D NavMesh and finds obstacle-avoiding paths around walls', () => {
    const world = new World();
    const map = new TileMap(12, 12);
    // Add a static wall obstacle blocking the direct line from (2,6) to (10,6)
    const wall = world.spawn();
    wall.set(C3D.Transform3D, makeTransform3D({ x: 6, y: 0, z: 6 }));
    wall.set(C3D.Collider3D, makeCollider3D({ shape: 'box', w: 1.2, h: 3, d: 5, offsetY: 1.5 }));

    const nav = new NavMesh3D(world, map);
    const path = nav.findPath({ x: 2, y: 0, z: 6 }, { x: 10, y: 0, z: 6 });
    expect(path.length).toBeGreaterThanOrEqual(2);
    // Must detour around the wall (z significantly above or below 6)
    const detoured = path.some((p) => Math.abs(p.z - 6) > 1.5);
    expect(detoured).toBe(true);
  });

  it('computes 3D spatial audio attenuation cleanly with distance', () => {
    const near = SpatialAudio3D.computeAttenuation({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 2, 30, 1);
    const mid = SpatialAudio3D.computeAttenuation({ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, 2, 30, 1);
    const far = SpatialAudio3D.computeAttenuation({ x: 0, y: 0, z: 0 }, { x: 40, y: 0, z: 0 }, 2, 30, 1);
    expect(near).toBeCloseTo(1, 3);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(near);
    expect(far).toBe(0);
  });

  it('solves 2-bone limb IK, head look-at IK, and foot-planting IK', () => {
    const ik = solveTwoBoneIK(
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0.4, z: 0.4 },
      { x: 0, y: 0, z: 1 },
      0.45,
      0.45,
    );
    expect(ik.reached).toBe(true);
    expect(ik.upperQuat).toHaveLength(4);
    expect(ik.lowerQuat).toHaveLength(4);

    const headQ = solveHeadLookAtIK({ x: 0, y: 1.6, z: 0 }, 0, { x: 2, y: 1.6, z: 2 }, 65, 1);
    expect(Math.abs(headQ[1])).toBeGreaterThan(0.1); // turned right toward +X

    const footPose = solveFootPlantIK(0, 0.25, 0);
    expect(footPose.bones.leftUpperLeg).toBeDefined();
    expect(footPose.bones.leftLowerLeg).toBeDefined();
  });

  it('smoothly crossfades between mocap clips in MocapHub', () => {
    const hub = new MocapHub();
    const idleClip = keyframesToMocapClip('idle_test', [
      { id: '1', t: 0, label: 'Idle 1', pose: POSE_PRESETS.idle!.pose },
      { id: '2', t: 1, label: 'Idle 2', pose: POSE_PRESETS.idle!.pose },
    ]);
    const aimClip = keyframesToMocapClip('aim_test', [
      { id: '1', t: 0, label: 'Aim 1', pose: POSE_PRESETS.aimPistol!.pose },
      { id: '2', t: 1, label: 'Aim 2', pose: POSE_PRESETS.aimPistol!.pose },
    ]);
    hub.registerClip(idleClip);
    hub.registerClip(aimClip);

    hub.playClipOnEntity(1, 'idle_test', { loop: true });
    const pIdle = hub.stepEntityClip(1, 0.05)!;
    hub.playClipOnEntity(1, 'aim_test', { loop: true, fadeDuration: 0.4 });
    const pMid = hub.stepEntityClip(1, 0.2)!; // halfway through 0.4s crossfade
    const pEnd = hub.stepEntityClip(1, 0.25)!;

    const blendCheck = blendMocapPoses(pIdle, pEnd, 0.5);
    expect(pMid.bones.rightUpperArm).toBeDefined();
    expect(blendCheck.bones.rightUpperArm).toBeDefined();
    // Mid-crossfade rightUpperArm should lie strictly between idle and aimPistol
    expect(pMid.bones.rightUpperArm![0]).not.toBeCloseTo(pIdle.bones.rightUpperArm![0], 2);
    expect(pMid.bones.rightUpperArm![0]).not.toBeCloseTo(pEnd.bones.rightUpperArm![0], 2);
  });

  it('packs 3D child nodes & bone sockets into Prefabs and expands them with linked parent IDs', () => {
    const enemy = {
      id: 'e1',
      name: 'Goblin',
      tags: ['enemy'],
      components: {
        transform: { x: 10, y: 8, h: 0, facing: 2 },
        [C3D.Transform3D]: makeTransform3D({ x: 10, y: 0, z: 8 }),
        [C3D.Mesh3D]: makeMesh3D({ shape: 'humanoid' }),
      },
    };
    const hat = {
      id: 'e2',
      name: 'Helmet',
      tags: [],
      components: {
        [C3D.Transform3D]: makeTransform3D({ x: 0, y: 1.7, z: 0, parent: 'e1' }),
        [C3D.Mesh3D]: makeMesh3D({ shape: 'cone' }),
      },
    };
    const gun = {
      id: 'e3',
      name: 'Blaster',
      tags: [],
      components: {
        [C3D.Transform3D]: makeTransform3D(),
        [C3D.BoneSocket3D]: makeBoneSocket3D({ targetEntity: 'e1', bone: 'rightHand' }),
      },
    };

    const prefab = extractPrefab(enemy, 'GoblinPrefab', [enemy, hat, gun]);
    const rootT3 = prefab.root.components[C3D.Transform3D] as ReturnType<typeof makeTransform3D>;
    expect(rootT3.x).toBe(0);
    expect(rootT3.y).toBe(0);
    expect(rootT3.z).toBe(0);
    expect(prefab.root.children).toHaveLength(2);

    const prefabs = new Map([[prefab.name, prefab]]);
    const expanded = expandEntities(
      [
        {
          id: 'inst_9',
          name: 'Goblin A',
          tags: [],
          prefab: 'GoblinPrefab',
          components: { [C3D.Transform3D]: makeTransform3D({ x: 3, y: 0, z: 4 }) },
        },
      ],
      prefabs,
    );
    expect(expanded.problems).toHaveLength(0);
    expect(expanded.entities).toHaveLength(3);
    const childHat = expanded.entities.find((x) => x.name === 'Helmet')!;
    const childGun = expanded.entities.find((x) => x.name === 'Blaster')!;
    expect((childHat.components[C3D.Transform3D] as { parent?: string }).parent).toBe('inst_9');
    expect((childGun.components[C3D.BoneSocket3D] as { targetEntity?: string }).targetEntity).toBe('inst_9');
  });

  it('parses STL geometry via Three.js STLLoader', () => {
    const asciiStl = `solid tri
facet normal 0 0 1
  outer loop
    vertex 0 0 0
    vertex 1 0 0
    vertex 0 1 0
  endloop
endfacet
endsolid tri`;
    const loader = new STLLoader();
    const geo = loader.parse(asciiStl);
    expect(geo.attributes.position?.count).toBe(3);
  });

  it('bakes a Sprite Studio SpriteData asset into a Three.js DataTexture for Sprite3D/HD-2D', () => {
    const sp = newSprite('hero_pixel', 16, 16);
    const tex = bakeSpriteFrameTexture(sp, 0, true);
    expect(tex.image.width).toBe(16);
    expect(tex.image.height).toBe(16);
    // Repeated lookup returns cached texture instance
    expect(bakeSpriteFrameTexture(sp, 0, true)).toBe(tex);
  });

  it('inflates a 2D sprite into a watertight 17-bone 3D SkinnedMesh avatar supporting AI Mocap & Bone Sockets', () => {
    const img = makeDemoSpriteRigImage();
    const avatar = new InflatedSpriteAvatar(img, { style: 'inflated', puffiness: 0.6, resolution: 28, autoRig: true });
    try {
      expect(avatar.skeleton).toBeDefined();
      expect(avatar.skeleton!.bones).toHaveLength(17);
      expect(avatar.getBoneObject('rightHand')).not.toBeNull();
      expect(avatar.getBoneObject('head')).not.toBeNull();

      const geo = avatar.skinnedMesh.geometry;
      expect(geo.attributes.position!.count).toBeGreaterThan(100);
      expect(geo.attributes.skinIndex).toBeDefined();
      expect(geo.attributes.skinWeight).toBeDefined();
      expect(geo.index!.count).toBeGreaterThan(200);

      // Verify applying a pose rotates skeleton bones cleanly
      avatar.applyPose({ bones: { rightUpperArm: [0, 0, 0.5, 0.866] }, blendshapes: { jawOpen: 0.6 } });
      const rArm = avatar.getBoneObject('rightUpperArm')!;
      expect(Math.abs(rArm.quaternion.z)).toBeGreaterThan(0.4);
    } finally {
      avatar.dispose();
    }

    // Also verify Voxel 3D extrude mode builds cleanly
    const voxel = new InflatedSpriteAvatar(img, { style: 'voxel', puffiness: 0.5, resolution: 24, autoRig: false });
    expect(voxel.skinnedMesh.geometry.attributes.position!.count).toBeGreaterThan(80);
    voxel.dispose();
  });
});
