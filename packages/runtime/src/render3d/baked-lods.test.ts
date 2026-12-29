import { Bone, Group, Mesh } from 'three';
import { expect, it } from 'vitest';
import { compatOf, currentFlags } from '../project/compat';
import { bakedLevels, followPose } from './baked-lods';
import { Renderer3D } from './renderer3d';

it('opts in new projects only and keeps sibling requests inside the project', () => {
  expect(compatOf({}).bakedModelLods).toBe(false);
  expect(currentFlags().bakedModelLods).toBe(true);
  expect(bakedLevels('models/hero.glb', 2)).toEqual(['models/hero-lod1.glb', 'models/hero-lod2.glb']);
  expect(bakedLevels('models/hero.glb', undefined)).toEqual([]);
  expect(bakedLevels('../hero.glb', 1)).toEqual([]);
  expect(bakedLevels('models/hero.glb', 'attacker')).toEqual([]);
});

it('loads imported models again when the project setting is changed while they are shown, and nothing else', () => {
  const nodes = new Map([[1, { meshSig: '{"shape":"model","modelAsset":"models/hero.glb"}' }], [2, { meshSig: '{"shape":"box"}' }]]);
  const view = { bakedModelLods: false, nodes };
  const set = (on: boolean) => Renderer3D.prototype.setBakedModelLods.call(view as unknown as Renderer3D, on);
  set(false);
  expect(nodes.get(1)!.meshSig).not.toBe('');
  set(true);
  expect(view.bakedModelLods).toBe(true);
  expect([...nodes.values()].map((n) => n.meshSig)).toEqual(['', '{"shape":"box"}']);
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
