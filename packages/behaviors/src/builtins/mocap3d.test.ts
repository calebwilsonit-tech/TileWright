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
});
