import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { toolDefinitions } from '../packages/assistant/src/tools';
import { MocapClipSchema, clipLoopSeam } from '../packages/runtime/src/mocap';
import { launchEditor } from './helpers';
import { MCP_FLAGS as flags, approve, call, connect, parse, waitForSession, words } from './mcp-client';

const ARKIT_52 = [
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
  'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight',
  'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight',
  'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft', 'eyeLookOutRight',
  'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight', 'eyeWideLeft', 'eyeWideRight',
  'jawForward', 'jawLeft', 'jawOpen', 'jawRight',
  'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight',
  'mouthFunnel', 'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight',
  'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight',
  'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut',
];

/**
 * Build a minimal, spec-valid glTF 2.0 binary (.glb) containing the exact 55-bone generated-character
 * skeleton hierarchy + a skinned humanoid proxy mesh with all 52 ARKit facial morph targets.
 */
function build55BoneCharacterGlb(): Buffer {
  type JointDef = { name: string; parent: number; t: [number, number, number] };
  const defs: JointDef[] = [];
  const add = (name: string, parent: number, t: [number, number, number]): number => {
    const idx = defs.length;
    defs.push({ name, parent, t });
    return idx;
  };
  const hips = add('hips', -1, [0, 0.9, 0]);
  const spine = add('spine', hips, [0, 0.12, 0]);
  const chest = add('chest', spine, [0, 0.15, 0]);
  const upperChest = add('upperChest', chest, [0, 0.16, 0]);
  const neck = add('neck', upperChest, [0, 0.16, 0]);
  const head = add('head', neck, [0, 0.11, 0]);
  add('jaw', head, [0, -0.05, 0.06]);
  add('leftEye', head, [0.035, 0.04, 0.09]);
  add('rightEye', head, [-0.035, 0.04, 0.09]);

  for (const [side, sign] of [['left', 1], ['right', -1]] as const) {
    const sh = add(`${side}Shoulder`, upperChest, [sign * 0.05, 0.1, 0]);
    const ua = add(`${side}UpperArm`, sh, [sign * 0.15, 0, 0]);
    const la = add(`${side}LowerArm`, ua, [sign * 0.08, -0.27, 0]);
    const hand = add(`${side}Hand`, la, [sign * 0.05, -0.26, 0]);
    for (const f of ['Index', 'Middle', 'Ring', 'Little']) {
      const p = add(`${side}${f}Proximal`, hand, [0, -0.06, 0.02]);
      const m = add(`${side}${f}Intermediate`, p, [0, -0.04, 0.01]);
      add(`${side}${f}Distal`, m, [0, -0.03, 0.01]);
    }
    const tm = add(`${side}ThumbMetacarpal`, hand, [-sign * 0.03, -0.03, 0.02]);
    const tp = add(`${side}ThumbProximal`, tm, [-sign * 0.02, -0.03, 0.01]);
    add(`${side}ThumbDistal`, tp, [-sign * 0.01, -0.02, 0.01]);
  }
  for (const [side, sign] of [['left', 1], ['right', -1]] as const) {
    const ul = add(`${side}UpperLeg`, hips, [sign * 0.1, -0.04, 0]);
    const ll = add(`${side}LowerLeg`, ul, [0, -0.4, 0]);
    const ft = add(`${side}Foot`, ll, [0, -0.36, 0]);
    add(`${side}Toes`, ft, [0, -0.08, 0.18]);
  }
  // Sanity: 55 joints total
  if (defs.length !== 55) throw new Error(`Expected 55 joints, got ${defs.length}`);

  const childrenByParent = new Map<number, number[]>();
  defs.forEach((d, i) => {
    if (d.parent >= 0) {
      const list = childrenByParent.get(d.parent) ?? [];
      list.push(i);
      childrenByParent.set(d.parent, list);
    }
  });

  // Simple 3-vertex triangle skinned to hips with 52 zero morph deltas (0..1.76m vertical bounds)
  const positions = new Float32Array([-0.25, 0, 0, 0.25, 0, 0, 0, 1.76, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const joints0 = new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const weights0 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const morphDelta = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0.01, 0]);
  // 55 identity inverse bind matrices
  const ibm = new Float32Array(55 * 16);
  for (let i = 0; i < 55; i++) {
    ibm[i * 16 + 0] = 1;
    ibm[i * 16 + 5] = 1;
    ibm[i * 16 + 10] = 1;
    ibm[i * 16 + 15] = 1;
  }

  const chunks: Buffer[] = [];
  const bufferViews: { buffer: number; byteOffset: number; byteLength: number; target?: number }[] = [];
  let byteOffset = 0;
  const pushView = (arr: ArrayBufferView, target?: number): number => {
    const raw = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    const pad = (4 - (raw.length % 4)) % 4;
    const padded = pad ? Buffer.concat([raw, Buffer.alloc(pad)]) : raw;
    const idx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: raw.length, ...(target ? { target } : {}) });
    chunks.push(padded);
    byteOffset += padded.length;
    return idx;
  };

  const posView = pushView(positions, 34962);
  const normView = pushView(normals, 34962);
  const jntView = pushView(joints0, 34962);
  const wgtView = pushView(weights0, 34962);
  const idxView = pushView(indices, 34963);
  const deltaView = pushView(morphDelta, 34962);
  const ibmView = pushView(ibm);

  const accessors: Record<string, unknown>[] = [
    { bufferView: posView, componentType: 5126, count: 3, type: 'VEC3', min: [-0.25, 0, 0], max: [0.25, 1.76, 0] },
    { bufferView: normView, componentType: 5126, count: 3, type: 'VEC3' },
    { bufferView: jntView, componentType: 5123, count: 3, type: 'VEC4' },
    { bufferView: wgtView, componentType: 5126, count: 3, type: 'VEC4' },
    { bufferView: idxView, componentType: 5123, count: 3, type: 'SCALAR' },
    { bufferView: deltaView, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [0, 0.01, 0] },
    { bufferView: ibmView, componentType: 5126, count: 55, type: 'MAT4' },
  ];

  const nodes: Record<string, unknown>[] = defs.map((d, i) => ({
    name: d.name,
    translation: d.t,
    ...(childrenByParent.has(i) ? { children: childrenByParent.get(i) } : {}),
  }));
  const meshNodeIdx = nodes.length;
  nodes.push({ name: 'Hero55Mesh', mesh: 0, skin: 0 });
  const rootNodeIdx = nodes.length;
  nodes.push({ name: 'Hero55Root', children: [hips, meshNodeIdx] });

  const gltf = {
    asset: { version: '2.0', generator: 'tilewright-e2e' },
    scene: 0,
    scenes: [{ nodes: [rootNodeIdx] }],
    nodes,
    skins: [{ inverseBindMatrices: 6, joints: defs.map((_, i) => i), skeleton: hips }],
    meshes: [
      {
        name: 'face',
        weights: new Array(ARKIT_52.length).fill(0),
        extras: { targetNames: ARKIT_52 },
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, JOINTS_0: 2, WEIGHTS_0: 3 },
            indices: 4,
            targets: ARKIT_52.map(() => ({ POSITION: 5 })),
          },
        ],
      },
    ],
    buffers: [{ byteLength: byteOffset }],
    bufferViews,
    accessors,
  };

  const jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  const jsonPadded = jsonPad ? Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]) : jsonBuf;
  const binBuf = Buffer.concat(chunks);
  const totalLen = 12 + 8 + jsonPadded.length + 8 + binBuf.length;

  const header = Buffer.alloc(12);
  header.write('glTF', 0, 4, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonPadded.length, 0);
  jsonHdr.write('JSON', 4, 4, 'ascii');

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.write('BIN\0', 4, 4, 'ascii');

  return Buffer.concat([header, jsonHdr, jsonPadded, binHdr, binBuf]);
}

async function create3D(page: Page): Promise<void> {
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill('VideoAnim Scene');
  await page.getByTestId('template-world-3d-mocap').locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('viewport-3d').locator('canvas')).toBeVisible({ timeout: 20_000 });
}

/**
 * Record a real, self-contained `.webm` video inside Chromium showing a clearly lit, full-body
 * walking human figure so real MediaPipe PoseLandmarker detects real human joints frame-by-frame.
 */
async function recordWalkingHumanWebm(page: Page, durationMs = 1800): Promise<Buffer> {
  const b64 = await page.evaluate(async (durMs) => {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 640;
    const ctx = canvas.getContext('2d')!;

    const stream = canvas.captureStream(24);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_500_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };
    const stopped = new Promise<void>((resolve) => {
      rec.onstop = () => resolve();
    });

    const drawPerson = (tSec: number): void => {
      // Bright neutral studio backdrop for clear silhouette contrast
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(0, 560, canvas.width, 80);

      const cx = 240;
      const phase = tSec * Math.PI * 2.2;
      const bob = Math.abs(Math.sin(phase)) * 8;
      const hipY = 345 - bob;
      const shY = 195 - bob;
      const headY = 128 - bob;
      const stride = Math.sin(phase);
      const armSwing = -stride;

      const drawLimb = (x1: number, y1: number, x2: number, y2: number, width: number, color: string): void => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };

      // Legs (dark trousers + shoes)
      const lHipX = cx - 26;
      const rHipX = cx + 26;
      const lKneeX = lHipX - 10 + stride * 24;
      const lKneeY = hipY + 102 - Math.max(0, stride) * 24;
      const lAnkX = lKneeX - 6 + stride * 34;
      const lAnkY = hipY + 205 - Math.max(0, stride) * 32;

      const rKneeX = rHipX + 10 - stride * 24;
      const rKneeY = hipY + 102 - Math.max(0, -stride) * 24;
      const rAnkX = rKneeX + 6 - stride * 34;
      const rAnkY = hipY + 205 - Math.max(0, -stride) * 32;

      drawLimb(lHipX, hipY, lKneeX, lKneeY, 34, '#1e293b');
      drawLimb(lKneeX, lKneeY, lAnkX, lAnkY, 26, '#1e293b');
      drawLimb(lAnkX, lAnkY, lAnkX - 12, lAnkY + 12, 22, '#0f172a');

      drawLimb(rHipX, hipY, rKneeX, rKneeY, 34, '#1e293b');
      drawLimb(rKneeX, rKneeY, rAnkX, rAnkY, 26, '#1e293b');
      drawLimb(rAnkX, rAnkY, rAnkX + 12, rAnkY + 12, 22, '#0f172a');

      // Torso (blue athletic shirt)
      ctx.fillStyle = '#2563eb';
      ctx.beginPath();
      ctx.moveTo(cx - 56, shY - 8);
      ctx.lineTo(cx + 56, shY - 8);
      ctx.lineTo(cx + 42, hipY + 14);
      ctx.lineTo(cx - 42, hipY + 14);
      ctx.closePath();
      ctx.fill();

      // Arms (shirt sleeve + skin forearm + hand)
      const lShX = cx - 56;
      const rShX = cx + 56;
      const lElbX = lShX - 24 + armSwing * 18;
      const lElbY = shY + 82 - Math.abs(armSwing) * 14;
      const lWriX = lElbX - 14 + armSwing * 38;
      const lWriY = lElbY + 68 - Math.max(0, armSwing) * 42;

      const rElbX = rShX + 24 - armSwing * 18;
      const rElbY = shY + 82 - Math.abs(armSwing) * 14;
      const rWriX = rElbX + 14 - armSwing * 38;
      const rWriY = rElbY + 68 - Math.max(0, -armSwing) * 42;

      drawLimb(lShX, shY, lElbX, lElbY, 26, '#2563eb');
      drawLimb(lElbX, lElbY, lWriX, lWriY, 20, '#e8be9e');
      drawLimb(rShX, shY, rElbX, rElbY, 26, '#2563eb');
      drawLimb(rElbX, rElbY, rWriX, rWriY, 20, '#e8be9e');

      // Neck & Head with clear facial features
      drawLimb(cx, shY - 4, cx, headY + 34, 24, '#e8be9e');
      ctx.fillStyle = '#e8be9e';
      ctx.beginPath();
      ctx.ellipse(cx, headY, 34, 42, 0, 0, Math.PI * 2);
      ctx.fill();
      // Hair
      ctx.fillStyle = '#271c15';
      ctx.beginPath();
      ctx.ellipse(cx, headY - 22, 35, 22, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      // Eyes, nose, mouth
      ctx.fillStyle = '#111827';
      ctx.beginPath();
      ctx.arc(cx - 12, headY - 4, 3.5, 0, Math.PI * 2);
      ctx.arc(cx + 12, headY - 4, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#9a3412';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, headY + 14, 10, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
    };

    rec.start(100);
    const t0 = performance.now();
    await new Promise<void>((resolve) => {
      const tick = (): void => {
        const elapsed = performance.now() - t0;
        drawPerson(elapsed / 1000);
        if (elapsed >= durMs) {
          resolve();
          return;
        }
        requestAnimationFrame(tick);
      };
      tick();
    });
    rec.stop();
    await stopped;
    const blob = new Blob(chunks, { type: mime });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
    return btoa(bin);
  }, durationMs);
  return Buffer.from(b64, 'base64');
}

test('video_to_animation works over real stdio MCP with approval, undo, 55-bone character playback, and Mocap Studio trim/loop UI', async () => {
  test.setTimeout(240_000);
  const { app, page, base, errors, workDir } = await launchEditor(undefined, {}, flags);
  let mcp: Client | undefined;
  try {
    await create3D(page);
    const dir = path.join(workDir, 'VideoAnim Scene');
    const session = await waitForSession(app, path.join(base, 'userdata'));
    const client = (mcp = await connect(['--session', session]));

    // 1. Verify exact tool schema parity between in-editor AI and MCP
    const { tools } = await client.listTools();
    const def = toolDefinitions().find((t) => t.name === 'video_to_animation');
    expect(def).toBeDefined();
    expect(tools.find((t) => t.name === 'video_to_animation')).toMatchObject({
      description: def!.description,
      inputSchema: def!.input_schema,
    });

    // 2. Write a real 55-bone + 52-morph GLB character and a real walking video inside the project
    await mkdir(path.join(dir, 'assets/models'), { recursive: true });
    await mkdir(path.join(dir, 'assets/video'), { recursive: true });
    await writeFile(path.join(dir, 'assets/models/hero55.glb'), build55BoneCharacterGlb());
    let walkWebm: Buffer = Buffer.alloc(0);
    try {
      walkWebm = await recordWalkingHumanWebm(page, 1800);
    } catch {
      walkWebm = Buffer.alloc(0);
    }
    if (walkWebm.length <= 2000) {
      // Headless Windows software GL can yield empty or failed MediaRecorder chunks; use the pre-recorded fixture.
      walkWebm = await readFile(new URL('./fixtures/walking-human.webm', import.meta.url));
    }
    expect(walkWebm.length).toBeGreaterThan(2000);
    await writeFile(path.join(dir, 'assets/video/walk-pad.webm'), walkWebm);
    await writeFile(path.join(dir, 'assets/video/empty.webm'), Buffer.alloc(0));
    await writeFile(path.join(dir, 'assets/video/notes.txt'), 'not video');

    // Reload mocap/model asset lists in editor
    await page.evaluate(() => window.__store!.loadMocapAssets());

    // 3. Enforce project containment, symlink rejection, extension allowlist & non-empty checks over real MCP
    const outsideDir = path.join(base, 'outside-vid');
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(outsideDir, 'escape.mp4'), Buffer.from([0, 0, 0, 24]));
    if (process.platform !== 'win32') {
      await symlink(path.join(outsideDir, 'escape.mp4'), path.join(dir, 'assets/video/linked.mp4'));
    }
    for (const badVideo of [
      '../outside-vid/escape.mp4',
      'assets/video/notes.txt',
      'assets/video/empty.webm',
      ...(process.platform !== 'win32' ? ['assets/video/linked.mp4'] : []),
    ]) {
      const res = await call(client, 'video_to_animation', { video: badVideo, name: 'bad-clip' });
      expect(res.isError, badVideo).toBe(true);
    }

    // 4. Create a 3D node with our generated 55-bone character GLB
    await approve(
      client,
      page,
      'create_3d_node',
      {
        name: 'Hero55',
        transform: { x: 8, y: 0, z: 8 },
        mesh: { shape: 'gltf', modelAsset: 'assets/models/hero55.glb', modelOwnSize: true },
      },
      'Create 3D node "Hero55"',
    );
    const heroNode = parse(await call(client, 'list_3d_nodes', { target: 'Hero55' }));
    expect(heroNode.mesh.modelAsset).toBe('assets/models/hero55.glb');

    // 5. Invoke video_to_animation over real stdio MCP (trim + seamless SLERP loop + assign to Hero55)
    const convRaw = await approve(
      client,
      page,
      'video_to_animation',
      {
        video: 'assets/video/walk-pad.webm',
        name: 'walk-pad-loop',
        mode: 'body',
        startSec: 0.2,
        endSec: 1.4,
        loop: true,
        fps: 12,
        target: 'Hero55',
      },
      'Convert video "assets/video/walk-pad.webm" to animation "walk-pad-loop"',
    );
    const convText = words(convRaw).replace(/^Applied\.\s*/, '');
    const convResult = JSON.parse(convText);
    expect(convResult.clipName).toBe('walk-pad-loop');
    expect(convResult.loop).toBe(true);
    expect(convResult.loopBlended).toBe(true);
    expect(convResult.detectedFrames).toBeGreaterThan(0);
    expect(convResult.seamAfterRad).toBeLessThan(0.02);
    expect(convResult.targetId).toBe(heroNode.id);

    // Verify saved .mocap.json on disk is valid & seamlessly looped
    const savedJson = JSON.parse(await readFile(path.join(dir, 'assets/mocap/walk-pad-loop.mocap.json'), 'utf8'));
    const savedClip = MocapClipSchema.parse(savedJson);
    expect(savedClip.loop).toBe(true);
    expect(savedClip.frames.length).toBeGreaterThanOrEqual(8);
    expect(clipLoopSeam(savedClip)).toBeLessThan(0.02);

    // 6. Start Play mode and prove the 55-bone character's bones are actively driven by the clip!
    await approve(client, page, 'start_play', {}, 'Play the open scene');
    await expect(page.getByTestId('btn-stop')).toBeVisible();
    await expect.poll(async () => parse(await call(client, 'get_game_state')).tick).toBeGreaterThan(2);

    const sampleHeroBones = async (): Promise<number[] | null> =>
      page.evaluate((sceneId) => {
        const vp3d = (window as unknown as { __viewport3d?: { renderer3d: { nodes?: Map<number, { avatar?: { getBoneObject(n: string): { quaternion: { x: number; y: number; z: number; w: number } } | null } }> } } }).__viewport3d;
        const play = window.__play;
        if (!vp3d || !play) return null;
        for (const e of play.sim.world.all()) {
          const meta = e.get<{ sceneId?: string }>('meta');
          if (meta?.sceneId !== sceneId) continue;
          const renderer = vp3d.renderer3d as unknown as { nodes: Map<number, { avatar?: { getBoneObject(n: string): { quaternion: { x: number; y: number; z: number; w: number } } | null } }> };
          const node = renderer.nodes.get(e.id);
          const leg = node?.avatar?.getBoneObject('leftUpperLeg');
          const arm = node?.avatar?.getBoneObject('rightUpperArm');
          if (!leg || !arm) return null;
          return [leg.quaternion.x, leg.quaternion.y, leg.quaternion.z, leg.quaternion.w, arm.quaternion.x, arm.quaternion.y, arm.quaternion.z, arm.quaternion.w];
        }
        return null;
      }, heroNode.id);

    await expect.poll(sampleHeroBones, { timeout: 15_000 }).not.toBeNull();
    const pose1 = (await sampleHeroBones())!;
    await page.waitForTimeout(450);
    const pose2 = (await sampleHeroBones())!;
    const delta = pose1.reduce((acc, v, i) => acc + Math.abs(v - pose2[i]!), 0);
    expect(delta).toBeGreaterThan(0.01);

    await approve(client, page, 'stop_play', {}, 'Stop Play');
    await expect.poll(async () => parse(await call(client, 'get_game_state')).playing).toBe(false);

    // 7. Undo the video_to_animation proposal and verify clip file & target node assignment revert cleanly
    const mocapBeforeUndo = await page.evaluate(
      (id) => window.__store!.doc!.getEntity(id)?.components.mocapAvatar as Record<string, unknown> | undefined,
      heroNode.id,
    );
    expect(mocapBeforeUndo?.clipName).toBe('walk-pad-loop');

    await page
      .getByTestId('proposal')
      .filter({ hasText: 'Convert video "assets/video/walk-pad.webm" to animation "walk-pad-loop"' })
      .getByTestId('proposal-undo')
      .click();
    await expect
      .poll(() =>
        readFile(path.join(dir, 'assets/mocap/walk-pad-loop.mocap.json'), 'utf8').catch((e: NodeJS.ErrnoException) =>
          e.code === 'ENOENT' ? null : 'err',
        ),
      )
      .toBe(null);
    await expect
      .poll(() =>
        page.evaluate((id) => window.__store!.doc!.getEntity(id)?.components.mocapAvatar ?? null, heroNode.id),
      )
      .toBe(null);

    // 8. Verify Mocap Studio previews both the built-in Realistic Male template and the project 55-bone GLB character
    await page.getByTestId('btn-ws-mocap').click();
    await expect(page.getByTestId('mocap-studio')).toBeVisible();
    await page.getByTestId('mocap-preview-avatar-select').selectOption('builtin:realistic-male');
    await expect(page.getByTestId('mocap-model-rig-info')).toContainText('55 bones', { timeout: 20_000 });
    await expect(page.getByTestId('mocap-model-rig-info')).toContainText('morphs');
    await page.getByTestId('mocap-preview-avatar-select').selectOption('model:assets/models/hero55.glb');
    await expect(page.getByTestId('mocap-model-rig-info')).toContainText('17/17 rig · 55 bones (30 fingers) · 52 morphs', {
      timeout: 15_000,
    });

    await page.getByTestId('btn-mocap-demo').click();
    await page.getByTestId('btn-mocap-record').click();
    await page.waitForTimeout(900);
    await page.getByTestId('btn-mocap-record').click();

    await expect(page.getByTestId('btn-auto-cycle')).toBeVisible();
    await page.getByTestId('btn-auto-cycle').click();
    await page.getByTestId('btn-apply-trim-loop').click();
    await expect(page.getByTestId('mocap-loop-seam')).toContainText('(Seamless)');
    await expect(page.getByTestId('btn-undo-trim')).toBeVisible();
    await page.getByTestId('btn-undo-trim').click();

    expect(errors).toEqual([]);
  } finally {
    await mcp?.close();
    await app.close().catch(() => undefined);
  }
});
