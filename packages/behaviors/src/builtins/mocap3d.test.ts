import { describe, expect, it } from 'vitest';
import { C3D, MocapClipSchema, Simulation, TileMap, makeMesh3D, makeTransform3D, mocapHub, physicsSystem } from '@tilewright/runtime';
import { addStandardSystems, actionDef, conditionDef, getBehavior } from '../index';

describe('3D & AI Mocap behaviors, conditions, and actions', () => {
  it('registers all 3D & Mocap behaviors and event blocks', () => {
    expect(getBehavior('mocapAvatar')).toBeDefined();
    expect(getBehavior('mocapGestureTrigger')).toBeDefined();
    expect(getBehavior('controller3d')).toBeDefined();
    expect(getBehavior('rotator3d')).toBeDefined();
    expect(getBehavior('bob3d')).toBeDefined();
    expect(getBehavior('lookAt3d')).toBeDefined();
    expect(getBehavior('rigidbody3d')).toBeDefined();
    expect(getBehavior('triggerVolume3d')).toBeDefined();
    expect(getBehavior('shooter3d')).toBeDefined();
    expect(getBehavior('projectile3d')).toBeDefined();
    expect(getBehavior('navAgent3d')).toBeDefined();
    expect(getBehavior('audioSource3d')).toBeDefined();
    expect(getBehavior('animatorStateMachine3d')).toBeDefined();
    expect(getBehavior('ik3d')).toBeDefined();
    expect(getBehavior('platformer25d')).toBeDefined();
    expect(getBehavior('topDown25d')).toBeDefined();
    expect(getBehavior('parallaxLayer3d')).toBeDefined();

    expect(conditionDef('mocapGesture')).toBeDefined();
    expect(conditionDef('mocapBlendshape')).toBeDefined();
    expect(conditionDef('mocapTrackingActive')).toBeDefined();
    expect(conditionDef('inTrigger3d')).toBeDefined();
    expect(conditionDef('body3dGrounded')).toBeDefined();
    expect(conditionDef('raycast3dHits')).toBeDefined();

    expect(actionDef('mocapPlayClip')).toBeDefined();
    expect(actionDef('setRotation3d')).toBeDefined();
    expect(actionDef('setScale3d')).toBeDefined();
    expect(actionDef('setColor3d')).toBeDefined();
    expect(actionDef('setLight3d')).toBeDefined();
    expect(actionDef('wearGarment3d')).toBeDefined();
    expect(actionDef('takeOffGarment3d')).toBeDefined();
    expect(actionDef('applyImpulse3d')).toBeDefined();
    expect(actionDef('setVelocity3d')).toBeDefined();
    expect(actionDef('playSpatialSound3d')).toBeDefined();
    expect(actionDef('attachBoneSocket3d')).toBeDefined();
    expect(actionDef('crossfadeMocapClip3d')).toBeDefined();
    expect(actionDef('setSprite3dClip')).toBeDefined();
    expect(actionDef('setSprite3dFlip')).toBeDefined();
    expect(actionDef('setCamera3dMode')).toBeDefined();
  });

  it('plays a saved mocap clip on a 3D humanoid entity and pushes poses to Renderer3D subscribers', () => {
    const clip = MocapClipSchema.parse({
      name: 'test-wave',
      fps: 30,
      duration: 1,
      loop: true,
      trimStart: 0,
      trimEnd: 1,
      frames: [
        { t: 0, bones: { head: [0, 0, 0, 1] }, blendshapes: { mouthSmileLeft: 0.2 } },
        { t: 1, bones: { head: [0, 0, 0, 1] }, blendshapes: { mouthSmileLeft: 0.9 } },
      ],
    });
    mocapHub.registerClip(clip);

    const sim = new Simulation(1);
    sim.map = new TileMap(16, 16);
    addStandardSystems(sim, physicsSystem);

    const hero = sim.world.spawn({
      name: 'Hero',
      tags: ['player'],
      components: {
        transform: { x: 4, y: 4, h: 0, facing: 2 },
        [C3D.Transform3D]: makeTransform3D({ x: 4, y: 0, z: 4 }),
        [C3D.Mesh3D]: makeMesh3D({ shape: 'humanoid' }),
        mocapAvatar: {
          source: 'clip',
          clipName: 'test-wave',
          trackBody: true,
          trackFace: true,
          trackHands: false,
          mirror: true,
          upperBodyOnly: false,
          rootMotion: true,
          smoothing: 0.4,
          loop: true,
          playbackSpeed: 1,
          autoStartCamera: false,
        },
        rotator3d: { speedX: 0, speedY: 90, speedZ: 0, requireSignal: false },
      },
    });

    const received: number[] = [];
    const off = mocapHub.onEntityPose((id, pose) => {
      if (id === hero.id) received.push(pose.blendshapes?.mouthSmileLeft ?? 0);
    });

    try {
      sim.step();
      sim.step();
      expect(received.length).toBe(2);
      expect(received[0]).toBeGreaterThan(0.19);
      const t3 = hero.get<{ ry: number }>(C3D.Transform3D)!;
      expect(t3.ry).toBeGreaterThan(2);
    } finally {
      off();
      mocapHub.clearPlayers();
    }
  });

  it('does not claim body ownership for face-only overlays when trackBody is true, and releases ownership when a non-looping body clip finishes', () => {
    const faceOnly = MocapClipSchema.parse({
      name: 'face-only-overlay',
      captureMode: 'face',
      hasBody: false,
      hasFace: true,
      fps: 30,
      duration: 0.5,
      loop: false,
      trimStart: 0,
      trimEnd: 0.5,
      frames: [
        { t: 0, bones: {}, blendshapes: { jawOpen: 0.4 } },
        { t: 0.5, bones: {}, blendshapes: { jawOpen: 0.8 } },
      ],
    });
    const oneshotBody = MocapClipSchema.parse({
      name: 'oneshot-body-clip',
      captureMode: 'body',
      hasBody: true,
      hasFace: false,
      fps: 30,
      duration: 0.05,
      loop: false,
      trimStart: 0,
      trimEnd: 0.05,
      frames: [
        { t: 0, bones: { rightUpperArm: [0.2, 0, 0, 0.98] } },
        { t: 0.05, bones: { rightUpperArm: [0.3, 0, 0, 0.95] } },
      ],
    });
    mocapHub.registerClip(faceOnly);
    mocapHub.registerClip(oneshotBody);

    const sim = new Simulation(1);
    sim.map = new TileMap(16, 16);
    addStandardSystems(sim, physicsSystem);

    const faceHero = sim.world.spawn({
      name: 'FaceHero',
      tags: [],
      components: {
        transform: { x: 2, y: 2, h: 0, facing: 2 },
        [C3D.Transform3D]: makeTransform3D({ x: 2, y: 0, z: 2 }),
        [C3D.Mesh3D]: makeMesh3D({ shape: 'humanoid' }),
        mocapAvatar: {
          source: 'clip',
          clipName: '',
          faceClipName: 'face-only-overlay',
          trackBody: true,
          trackFace: true,
          trackHands: false,
          mirror: false,
          upperBodyOnly: false,
          rootMotion: true,
          smoothing: 0.4,
          loop: false,
          playbackSpeed: 1,
          playClipAudio: false,
          autoStartCamera: false,
        },
      },
    });

    const bodyHero = sim.world.spawn({
      name: 'BodyHero',
      tags: [],
      components: {
        transform: { x: 5, y: 2, h: 0, facing: 2 },
        [C3D.Transform3D]: makeTransform3D({ x: 5, y: 0, z: 2 }),
        [C3D.Mesh3D]: makeMesh3D({ shape: 'humanoid' }),
        mocapAvatar: {
          source: 'clip',
          clipName: 'oneshot-body-clip',
          trackBody: true,
          trackFace: false,
          trackHands: false,
          mirror: false,
          upperBodyOnly: false,
          rootMotion: true,
          smoothing: 0.4,
          loop: false,
          playbackSpeed: 1,
          playClipAudio: false,
          autoStartCamera: false,
        },
      },
    });

    const faceOpts: { body: boolean; face: boolean }[] = [];
    const bodyOpts: { body: boolean; face: boolean }[] = [];
    const cleared: number[] = [];
    const offPose = mocapHub.onEntityPose((id, _pose, opts) => {
      if (id === faceHero.id) faceOpts.push({ body: opts.body, face: opts.face });
      if (id === bodyHero.id) bodyOpts.push({ body: opts.body, face: opts.face });
    });
    const offClear = mocapHub.onEntityPoseClear((id) => {
      cleared.push(id);
    });

    try {
      // Tick 1 (~16.7ms): face-only overlay pushes face=true, body=false; oneshot body clip pushes body=true
      sim.step();
      expect(faceOpts).toEqual([{ body: false, face: true }]);
      expect(bodyOpts).toEqual([{ body: true, face: false }]);

      // Advance past the 0.05s oneshot body clip -> clip unregisters and emits pose clear for bodyHero
      for (let i = 0; i < 6; i++) sim.step();
      expect(mocapHub.getEntityClipName(bodyHero.id)).toBeNull();
      expect(cleared).toContain(bodyHero.id);
    } finally {
      offPose();
      offClear();
      mocapHub.clearPlayers();
    }
  });
});
