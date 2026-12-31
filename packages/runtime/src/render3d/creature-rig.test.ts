import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CREATURE_BONES, ProceduralCreatureRig, generateCreatureClips } from './creature-rig';
import { GltfHumanoidAdapter } from './humanoid-rig';
import { ModelAnimator } from './model-animator';
import { makeCreatureAppearance, makeMesh3D, type CreatureArchetype } from './types';

describe('ProceduralCreatureRig', () => {
  const archetypes: CreatureArchetype[] = ['quadruped', 'avian', 'arachnid'];

  for (const archetype of archetypes) {
    it(`builds grounded ${archetype} rig with all expected bones and seamless looping clips`, () => {
      const rig = new ProceduralCreatureRig(makeCreatureAppearance({ archetype }));
      // Every canonical bone exists and is reachable case-insensitively
      for (const boneName of CREATURE_BONES[archetype]) {
        const b = rig.getBoneObject(boneName);
        expect(b, `missing bone ${boneName}`).not.toBeNull();
        expect(rig.getBoneObject(boneName.toUpperCase())).toBe(b);
      }

      // Grounded near y = 0
      rig.root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(rig.root);
      expect(box.isEmpty()).toBe(false);
      expect(Math.abs(box.min.y)).toBeLessThan(0.02);

      // Animation clips exist and advance bone transforms smoothly
      const clips = generateCreatureClips(rig);
      const expectedClips = archetype === 'avian' ? ['idle', 'walk', 'run', 'fly'] : ['idle', 'walk', 'run'];
      expect(clips.map((c) => c.name)).toEqual(expectedClips);

      const animator = new ModelAnimator(rig.root, clips);
      animator.play('walk');
      const probeName = archetype === 'quadruped' ? 'frontLeftUpper' : archetype === 'avian' ? 'leftLegUpper' : 'leg1LCoxa';
      const probe = rig.getBoneObject(probeName)!;

      animator.update(0.01);
      const qStart = probe.quaternion.clone();
      animator.update(0.22);
      const qMid = probe.quaternion.clone();
      expect(qStart.angleTo(qMid)).toBeGreaterThan(0.05);

      // Seamless loop: first and last keyframe of every track match
      for (const clip of clips) {
        for (const track of clip.tracks) {
          const stride = track.getValueSize();
          const lastBase = track.values.length - stride;
          for (let k = 0; k < stride; k++) {
            expect(track.values[lastBase + k]).toBeCloseTo(track.values[k]!, 4);
          }
        }
      }

      rig.dispose();
    });
  }

  it('GltfHumanoidAdapter.getBoneObject resolves arbitrary non-humanoid GLB bone names for BoneSocket3D', () => {
    const root = new THREE.Group();
    const pelvis = new THREE.Bone();
    pelvis.name = 'pelvis';
    const tailTip = new THREE.Bone();
    tailTip.name = 'TailTip';
    pelvis.add(tailTip);
    root.add(pelvis);

    const adapter = new GltfHumanoidAdapter(root, 1.0, true);
    expect(adapter.getBoneObject('TailTip')).toBe(tailTip);
    expect(adapter.getBoneObject('tailtip')).toBe(tailTip);
    expect(adapter.getBoneObject('nonexistent')).toBeNull();
    adapter.dispose();
  });

  it('makeMesh3D populates creature defaults, clamps NaN proportions, keeps avian wings above floor, and lifts arachnid legs upward', () => {
    const m = makeMesh3D({ shape: 'creature' });
    expect(m.creature?.archetype).toBe('quadruped');

    // NaN proportions fall back safely without poisoning bounding box
    const safeRig = new ProceduralCreatureRig(makeCreatureAppearance({ archetype: 'quadruped', scale: Number.NaN, legLength: Number.NaN }));
    safeRig.root.updateMatrixWorld(true);
    const safeBox = new THREE.Box3().setFromObject(safeRig.root);
    expect(Number.isFinite(safeBox.min.y)).toBe(true);
    safeRig.dispose();

    // Avian idle folded wings stay above the ground plane even at wingSpan = 1.3
    const bird = new ProceduralCreatureRig(makeCreatureAppearance({ archetype: 'avian', wingSpan: 1.3 }));
    const birdAnim = new ModelAnimator(bird.root, generateCreatureClips(bird));
    birdAnim.play('idle');
    birdAnim.update(0.2);
    bird.root.updateMatrixWorld(true);
    const tipPos = new THREE.Vector3();
    bird.getBoneObject('leftWingTip')!.getWorldPosition(tipPos);
    expect(tipPos.y).toBeGreaterThan(0.05);
    bird.resetPose();
    bird.dispose();

    // Arachnid swing phase lifts leg1L tibia UPWARD (higher world Y than rest)
    const spider = new ProceduralCreatureRig(makeCreatureAppearance({ archetype: 'arachnid' }));
    spider.root.updateMatrixWorld(true);
    const restTip = new THREE.Vector3();
    spider.getBoneObject('leg1LTibia')!.getWorldPosition(restTip);
    const spiderAnim = new ModelAnimator(spider.root, generateCreatureClips(spider));
    spiderAnim.play('walk');
    spiderAnim.update(0.01);
    spider.root.updateMatrixWorld(true);
    const liftedTip = new THREE.Vector3();
    spider.getBoneObject('leg1LTibia')!.getWorldPosition(liftedTip);
    expect(liftedTip.y).toBeGreaterThan(restTip.y + 0.02);
    spider.dispose();
  });
});
