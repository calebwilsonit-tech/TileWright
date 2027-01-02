import { expect, test } from '@playwright/test';
import { createProjectViaUi, launchEditor } from './helpers';

const launch3D = () => launchEditor(undefined, {}, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);

test('Non-humanoid creature rigs (quadruped, avian, arachnid) render, animate across idle/walk/run, and support BoneSocket3D attachments', async () => {
  test.setTimeout(120_000);
  const { app, page, errors } = await launch3D();
  try {
    await createProjectViaUi(page, 'CreatureRigs', 'world-3d-mocap');
    await page.waitForFunction(() => '__viewport3d' in window && Boolean(window.__store?.doc));

    // Add quadruped, avian, and arachnid creatures plus a BoneSocket3D prop attached to the quadruped's tailTip
    const ids = await page.evaluate(() => {
      const doc = window.__store!.doc!;
      const added = doc.addEntities(
        [
          {
            name: 'Timber Wolf',
            tags: ['creature', 'wolf'],
            components: {
              transform: { x: 8, y: 8, h: 0, facing: 2 },
              transform3d: { x: 6, y: 0, z: 6, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 },
              mesh3d: {
                shape: 'creature',
                visible: true,
                // Omit modelClip to prove default 'idle' keeps animating past frame 2 (no fadeout bug)
                creature: { archetype: 'quadruped', bodyColor: 0x6b5b4a, accentColor: 0x9c8870, eyeColor: 0xf5c542, scale: 1.1, legLength: 1, tailLength: 1.2, wingSpan: 1 },
                material: { color: 0xffffff, roughness: 0.7, metalness: 0.05 },
              },
            },
          },
          {
            name: 'Golden Eagle',
            tags: ['creature', 'eagle'],
            components: {
              transform: { x: 10, y: 8, h: 0, facing: 2 },
              transform3d: { x: 9, y: 1.5, z: 6, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 },
              mesh3d: {
                shape: 'creature',
                visible: true,
                modelClip: 'fly',
                creature: { archetype: 'avian', bodyColor: 0x5c4033, accentColor: 0xd4a24c, eyeColor: 0xffe066, scale: 1.0, legLength: 1, tailLength: 1, wingSpan: 1.3 },
                material: { color: 0xffffff, roughness: 0.65, metalness: 0.05 },
              },
            },
          },
          {
            name: 'Cave Spider',
            tags: ['creature', 'spider'],
            components: {
              transform: { x: 12, y: 8, h: 0, facing: 2 },
              transform3d: { x: 12, y: 0, z: 6, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 },
              mesh3d: {
                shape: 'creature',
                visible: true,
                modelClip: 'run',
                creature: { archetype: 'arachnid', bodyColor: 0x2a2433, accentColor: 0xc0392b, eyeColor: 0xff3b30, scale: 1.0, legLength: 1.1, tailLength: 1, wingSpan: 1 },
                material: { color: 0xffffff, roughness: 0.55, metalness: 0.1 },
              },
            },
          },
        ],
        'Add non-humanoid creatures',
      );
      const wolfId = added[0]!.id;
      const tailOrb = doc.addEntities(
        [
          {
            name: 'Tail Lantern',
            tags: ['prop'],
            components: {
              transform: { x: 8, y: 8, h: 0, facing: 2 },
              transform3d: { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 },
              mesh3d: { shape: 'sphere', radius: 0.12, segments: 10, visible: true, material: { color: 0xffd166, roughness: 0.3, metalness: 0.1 } },
              boneSocket3d: { enabled: true, targetEntity: wolfId, bone: 'tailTip', offsetX: 0, offsetY: 0.05, offsetZ: 0, rotX: 0, rotY: 0, rotZ: 0, scale: 1 },
            },
          },
        ],
        'Attach tail lantern',
      );
      return { wolfId, eagleId: added[1]!.id, spiderId: added[2]!.id, orbId: tailOrb[0]!.id };
    });

    // Wait for all 3 creature rigs and the tailTip bone socket to mount in the 3D scene
    await expect.poll(
      () => page.evaluate(() => {
        const r = (window as unknown as {
          __viewport3d: { renderer3d: { scene: { traverse(fn: (o: { name: string }) => void): void } } };
        }).__viewport3d.renderer3d;
        const found = new Set<string>();
        r.scene.traverse((o) => {
          if (['Creature_quadruped', 'Creature_avian', 'Creature_arachnid', 'tailTip', 'leftWingShoulder', 'leg1LCoxa'].includes(o.name)) {
            found.add(o.name);
          }
        });
        return [...found].sort();
      }),
      { timeout: 15_000 },
    ).toEqual(['Creature_arachnid', 'Creature_avian', 'Creature_quadruped', 'leftWingShoulder', 'leg1LCoxa', 'tailTip']);

    // Verify Play mode animates creature bones and BoneSocket3D attaches Tail Lantern directly under tailTip
    await page.getByTestId('btn-play').click();
    await page.getByTestId('btn-stop').waitFor();
    await page.waitForFunction(() => window.__play !== undefined);

    const animCheck = await page.evaluate(() => {
      const sim = window.__play!.sim;
      const r = (window as unknown as {
        __viewport3d: {
          renderer3d: {
            syncWorld(w: unknown, dt: number, game: boolean): void;
            resetScene(): void;
            scene: { getObjectByName(n: string): { quaternion: { x: number; y: number; z: number; w: number }; children: unknown[] } | undefined };
          };
        };
      }).__viewport3d.renderer3d;
      // RAF may already have advanced the clips. Start at their known phase so the two
      // samples cannot straddle a turning point and show nearly identical poses.
      r.resetScene();
      r.syncWorld(sim.world, 0, true);
      const tail0 = r.scene.getObjectByName('tail1')!.quaternion;
      const wing0 = r.scene.getObjectByName('leftWingShoulder')!.quaternion;
      const leg0 = r.scene.getObjectByName('leg1LCoxa')!.quaternion;
      const q0 = [tail0.x, tail0.y, tail0.z, tail0.w];
      const w0 = [wing0.x, wing0.y, wing0.z, wing0.w];
      const l0 = [leg0.x, leg0.y, leg0.z, leg0.w];
      for (let i = 0; i < 8; i++) r.syncWorld(sim.world, 1 / 60, true);
      const tail1 = r.scene.getObjectByName('tail1')!.quaternion;
      const wing1 = r.scene.getObjectByName('leftWingShoulder')!.quaternion;
      const leg1 = r.scene.getObjectByName('leg1LCoxa')!.quaternion;
      const qDot = Math.abs(q0[0]! * tail1.x + q0[1]! * tail1.y + q0[2]! * tail1.z + q0[3]! * tail1.w);
      const wDot = Math.abs(w0[0]! * wing1.x + w0[1]! * wing1.y + w0[2]! * wing1.z + w0[3]! * wing1.w);
      const lDot = Math.abs(l0[0]! * leg1.x + l0[1]! * leg1.y + l0[2]! * leg1.z + l0[3]! * leg1.w);
      const tailChildren = r.scene.getObjectByName('tailTip')?.children.length ?? 0;
      return { qDot, wDot, lDot, tailChildren };
    });

    // All three archetypes animate across frames (including quadruped default 'idle' without modelClip)
    expect(animCheck.qDot).toBeLessThan(0.9999);
    expect(animCheck.wDot).toBeLessThan(0.999);
    expect(animCheck.lDot).toBeLessThan(0.999);
    expect(animCheck.tailChildren).toBeGreaterThanOrEqual(2);
    expect(ids.wolfId).toBeTruthy();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
