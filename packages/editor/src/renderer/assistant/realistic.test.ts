import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../bundled';
import { C3D, makeMesh3D, newScene, type Mesh3D } from '@tilewright/runtime';
import { store } from '../app/store';
import { EditorDoc } from '../model/doc';
import * as files from '../project/assistant-files';
import { prepare3DAction } from './scene3d-tools';
import { lookView, nodeView } from '../../shared/scene3d-data';
import { makeRealistic } from './systems-tools';

const sceneWithRock = () => {
  const doc = EditorDoc.fromScene(newScene('T', 8, 8));
  doc.addEntities([{ name: 'Rock', tags: [], components: { [C3D.Mesh3D]: makeMesh3D() } }], 'Add');
  vi.spyOn(store, 'doc', 'get').mockReturnValue(doc);
  return doc;
};
const rock = (doc: EditorDoc) => (doc.entities.find((e) => e.name === 'Rock')!.components[C3D.Mesh3D] as Mesh3D).material;

afterEach(() => vi.restoreAllMocks());

describe('make_realistic', () => {
  it('applies the preset, the extra settings and the surfaces, and one undo takes all of it back', async () => {
    const doc = sceneWithRock();
    const before = JSON.stringify([doc.env3d, rock(doc)]);
    const p = makeRealistic({ environment: { exposure: 0.9 }, objects: [{ target: 'Rock', surface: 'rock', metalness: 0 }] });
    await p.apply();
    expect(doc.env3d).toMatchObject({ toneMapping: 'aces', exposure: 0.9, ambientOcclusion: { enabled: true } });
    expect(rock(doc)).toMatchObject({ surface: 'rock', metalness: 0 });
    expect(await p.undo!()).toBe(true);
    expect(JSON.stringify([doc.env3d, rock(doc)])).toBe(before);
  });

  it('keeps the other bloom settings when one is changed', async () => {
    const doc = sceneWithRock();
    await makeRealistic({ environment: { postProcess: { bloomStrength: 0.9 } } }).apply();
    expect(doc.env3d!.postProcess).toMatchObject({ enabled: true, bloomStrength: 0.9, bloomThreshold: 1, vignette: 0.25 });
  });

  it('undoes only its own change, even when a later one has the same name', async () => {
    const doc = sceneWithRock();
    const first = makeRealistic({ preset: false, environment: { exposure: 0.8 } });
    await first.apply();
    await makeRealistic({ preset: false, environment: { exposure: 1.4 } }).apply();
    expect(await first.undo!()).toBe(false);
    expect(doc.env3d!.exposure).toBe(1.4);
  });

  it('keeps what the person changed while the card waited', async () => {
    const doc = sceneWithRock();
    const p = makeRealistic({ preset: false, objects: [{ target: 'Rock', roughness: 0.9 }] });
    doc.setEnv3D({ exposure: 1.8 }, 'mine');
    await p.apply();
    expect(doc.env3d!.exposure).toBe(1.8);
    expect(rock(doc).roughness).toBe(0.9);
  });

  it('says so instead of pretending to change what an imported model brings with it', () => {
    const doc = sceneWithRock();
    doc.updateEntities([doc.entities.find((e) => e.name === 'Rock')!.id], 'm', (x) => ((x.components[C3D.Mesh3D] as Mesh3D).modelAsset = 'assets/models/car.glb'));
    expect(() => makeRealistic({ objects: [{ target: 'Rock', roughness: 0.2 }] })).toThrow(/keeps its own roughness/);
    expect(() => makeRealistic({ objects: [{ target: 'Rock', rimStrength: 0.3 }] })).not.toThrow();
  });

  it('refuses settings and objects that do not exist, changing nothing', () => {
    const doc = sceneWithRock();
    expect(() => makeRealistic({ environment: { sparkle: 1 } })).toThrow(/no environment setting "sparkle"/);
    expect(() => makeRealistic({ objects: [{ target: 'Tree' }] })).toThrow(/no object "Tree"/);
    expect(doc.env3d).toBeUndefined();
  });
});

it('round-trips wind through the shared scene tools, save data and undo history', async () => {
  const doc = sceneWithRock();
  doc.setEnv3D({ exposure: 1.3 });
  const settings = { windStrength: 0, windDirection: 155, windTurbulence: 0.84 };
  const patch = await prepare3DAction('set_3d_environment', { settings });
  await patch!.apply();
  vi.spyOn(files, 'assistantFiles').mockReturnValue({} as ReturnType<typeof files.assistantFiles>);
  const mesh = { windMode: 'cloth', windScale: 0.6 };
  const object = await prepare3DAction('update_3d_node', { target: 'Rock', mesh });
  await object!.apply();
  const saved = EditorDoc.fromScene(JSON.parse(JSON.stringify(doc.toScene())));
  expect(lookView(saved.entities, saved.env3d)).toMatchObject({ environment: { ...settings, exposure: 1.3 } });
  expect(nodeView(saved.entities.find((e) => e.name === 'Rock')!)).toMatchObject({ mesh });
  expect(await object!.undo!()).toBe(true);
  expect(await patch!.undo!()).toBe(true);
  expect(doc.env3d?.windStrength).toBeUndefined();
  expect(lookView(doc.entities, doc.env3d)).toMatchObject({ environment: { windStrength: 0.25, windDirection: 35, windTurbulence: 0.4 } });
});
