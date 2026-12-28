import { Bone, Group, Mesh } from 'three';
import { expect, it } from 'vitest';
import { compatOf, currentFlags } from '../project/compat';
import { bakedLevels, followPose } from './baked-lods';

it('opts in new projects only and keeps sibling requests inside the project', () => {
  expect(compatOf({}).bakedModelLods).toBe(false);
  expect(currentFlags().bakedModelLods).toBe(true);
  expect(bakedLevels('models/hero.glb', 2)).toEqual(['models/hero-lod1.glb', 'models/hero-lod2.glb']);
  expect(bakedLevels('models/hero.glb', undefined)).toEqual([]);
  expect(bakedLevels('../hero.glb', 1)).toEqual([]);
  expect(bakedLevels('models/hero.glb', 'attacker')).toEqual([]);
});

it('matches bones and morph names across independently baked geometry', () => {
  function model(reverse: boolean) {
    const root = new Group();
    const bone = new Bone();
    const face = new Mesh();
    bone.name = 'hips';
    face.name = 'face';
    face.morphTargetDictionary = reverse ? { jawOpen: 1, eyeBlinkLeft: 0 } : { jawOpen: 0, eyeBlinkLeft: 1 };
    face.morphTargetInfluences = [0, 0];
    root.add(bone, face);
    return { root, bone, face };
  }
  const base = model(false), low = model(true);
  const sync = followPose(base.root, low.root);
  base.bone.position.y = 0.87;
  base.face.morphTargetInfluences![0] = 0.6;
  sync();
  expect(low.bone.position.y).toBe(0.87);
  expect(low.face.morphTargetInfluences).toEqual([0, 0.6]);
});
