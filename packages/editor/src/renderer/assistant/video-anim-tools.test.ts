import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  C3D,
  MocapTracker,
  makeTransform3D,
  type EntityData,
  type MocapClip,
  type VideoTrackStats,
} from '@tilewright/runtime';

// ---- In-memory mocked store & filesystem ----

type MockProject = { dir: string; project: { assistantDeny: string[] } };

const disk = new Map<string, Uint8Array>();
let removeError: Error | null = null;
const notify = vi.fn();

function makeDoc(entities: EntityData[] = []) {
  const stack: { label: string; before: EntityData[] }[] = [];
  const doc = {
    entities,
    history: {
      get top() {
        return stack[stack.length - 1];
      },
    },
    getEntity(id: string) {
      return doc.entities.find((e) => e.id === id);
    },
    updateEntities(ids: string[], label: string, mutate: (e: EntityData) => void) {
      const snapshot = structuredClone(doc.entities);
      for (const id of ids) {
        const e = doc.entities.find((x) => x.id === id);
        if (e) mutate(e);
      }
      stack.push({ label, before: snapshot });
    },
    undo() {
      const entry = stack.pop();
      if (entry) {
        doc.entities.length = 0;
        doc.entities.push(...entry.before);
      }
    },
  };
  return doc;
}

const mockState: {
  mode: 'edit' | 'play';
  navigating: boolean;
  project: MockProject | null;
} = {
  mode: 'edit',
  navigating: false,
  project: { dir: '/proj-a', project: { assistantDeny: [] } },
};

let activeDoc = makeDoc();

const mockFs = {
  exists: vi.fn(async (file: string) => disk.has(file)),
  read: vi.fn(async (file: string) => {
    const b = disk.get(file);
    if (!b) throw new Error(`ENOENT: ${file}`);
    return new TextDecoder().decode(b);
  }),
  readBinary: vi.fn(async (file: string) => {
    const b = disk.get(file);
    if (!b) throw new Error(`ENOENT: ${file}`);
    return b.slice();
  }),
  write: vi.fn(async (file: string, text: string) => {
    disk.set(file, new TextEncoder().encode(text));
  }),
  writeBinary: vi.fn(async (file: string, bytes: Uint8Array) => {
    disk.set(file, bytes.slice());
  }),
  remove: vi.fn(async (file: string) => {
    if (removeError) throw removeError;
    disk.delete(file);
  }),
  list: vi.fn(async () => []),
};

const projectFile = vi.fn(async (req: { root: string; relative: string; deny: string[]; op: string }) => {
  if (req.op === 'checkVideo') return { size: 4096, mime: 'video/mp4' as const };
  if (req.op === 'readVideo') return new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  if (req.op === 'check') return undefined;
  return undefined;
});

const saveMocapClip = vi.fn(async (clip: MocapClip, opts?: { expectedProjectDir?: string; signal?: AbortSignal }) => {
  if (opts?.signal?.aborted) return null;
  if (opts?.expectedProjectDir !== undefined) {
    if (!mockState.project || mockState.project.dir !== opts.expectedProjectDir || mockState.navigating) return null;
  }
  const dir = mockState.project!.dir;
  const file = `${dir}/assets/mocap/${clip.name}.mocap.json`;
  await mockFs.write(file, JSON.stringify(clip, null, 2));
  return clip;
});

const deleteMocapClip = vi.fn(async (name: string, opts?: { expectedProjectDir?: string }) => {
  if (opts?.expectedProjectDir !== undefined) {
    if (!mockState.project || mockState.project.dir !== opts.expectedProjectDir || mockState.navigating) {
      throw new Error('The open project changed; clip deletion was aborted.');
    }
  }
  const dir = mockState.project!.dir;
  await mockFs.remove(`${dir}/assets/mocap/${name}.mocap.json`);
});

const loadMocapAssets = vi.fn(async () => undefined);

vi.mock('../app/store', () => ({
  store: {
    get state() {
      return mockState;
    },
    get doc() {
      return activeDoc;
    },
    saveMocapClip,
    deleteMocapClip,
    loadMocapAssets,
    notify,
  },
}));

vi.mock('../project/api', () => ({
  api: () => ({
    fs: mockFs,
    assistant: { projectFile },
  }),
  joinPath: (...parts: string[]) => parts.join('/'),
}));

const { setPermissionGuard } = await import('./tool-core');
const {
  prepareVideoToAnimation,
  sanitizeAnimationClipName,
  sanitizeVideoToolError,
  validateVideoToAnimationInput,
} = await import('./video-anim-tools');

function makeSampleRawClip(name = 'walk'): MocapClip {
  return {
    schemaVersion: 1,
    name,
    captureMode: 'body',
    fps: 12,
    duration: 1.0,
    hasBody: true,
    hasFace: false,
    hasHands: false,
    loop: true,
    trimStart: 0,
    trimEnd: 1.0,
    audioOffset: 0,
    frames: [
      { t: 0, bones: { hips: [0, 0, 0, 1], leftUpperLeg: [0.1, 0, 0, 0.995] } },
      { t: 0.5, bones: { hips: [0, 0, 0, 1], leftUpperLeg: [-0.1, 0, 0, 0.995] } },
      { t: 1.0, bones: { hips: [0, 0, 0, 1], leftUpperLeg: [0.1, 0, 0, 0.995] } },
    ],
  };
}

function makeStats(overrides: Partial<VideoTrackStats> = {}): VideoTrackStats {
  return {
    windowFrames: 3,
    bodyDetections: 3,
    faceDetections: 0,
    handDetections: 0,
    detectedFrames: 3,
    sourceDuration: 1.0,
    windowStart: 0,
    windowEnd: 1.0,
    ...overrides,
  };
}

describe('video_to_animation input validation & error sanitization', () => {
  it('sanitizes valid clip names and rejects empty or reserved names', () => {
    expect(sanitizeAnimationClipName('Walk Pad Take 1!')).toBe('Walk-Pad-Take-1');
    expect(sanitizeAnimationClipName('run_loop_02')).toBe('run_loop_02');
    expect(() => sanitizeAnimationClipName('CON')).toThrow();
    expect(() => sanitizeAnimationClipName('nul')).toThrow();
  });

  it('accepts valid .mp4/.webm options and rejects invalid extensions or bounds', () => {
    const parsed = validateVideoToAnimationInput({
      video: 'assets/video/walk-pad.mp4',
      name: 'pad walk',
      mode: 'body',
      startSec: 1.0,
      endSec: 2.5,
      loop: true,
      fps: 24,
      target: 'Hero',
    });
    expect(parsed).toEqual({
      video: 'assets/video/walk-pad.mp4',
      clipName: 'pad-walk',
      mode: 'body',
      startSec: 1.0,
      endSec: 2.5,
      loop: true,
      autoTrimLoop: false,
      crossfadeSec: undefined,
      fps: 24,
      target: 'Hero',
    });

    expect(() => validateVideoToAnimationInput({ video: 'assets/video/walk.mov', name: 'walk' })).toThrow('.mp4 or .webm');
    expect(() => validateVideoToAnimationInput({ video: 'assets/video/walk.txt', name: 'walk' })).toThrow('.mp4 or .webm');
    expect(() => validateVideoToAnimationInput({ video: 'assets/video/walk.mp4', name: 'walk', startSec: 2, endSec: 1.5 })).toThrow('greater than startSec');
    expect(() => validateVideoToAnimationInput({ video: 'assets/video/walk.mp4', name: 'walk', crossfadeSec: 5 })).toThrow('between 0 and 2');
  });

  it('sanitizes POSIX, Windows, UNC host paths and Electron IPC wrappers from error strings', () => {
    const posix = sanitizeVideoToolError(
      new Error("Error invoking remote method 'assistant:project-file': Error: ENOENT: no such file or directory, open '/home/alice/secret/walk.mp4'"),
    );
    expect(posix).not.toContain('/home/alice');
    expect(posix).not.toContain('Error invoking remote method');

    const win = sanitizeVideoToolError(new Error("EACCES: permission denied, open 'C:\\Users\\bob\\game\\walk.mp4'"));
    expect(win).not.toContain('C:\\Users\\bob');

    const unquoted = sanitizeVideoToolError(new Error('Failed reading /Users/charlie/private/video.webm and \\\\fileserver\\share\\vid.mp4'));
    expect(unquoted).not.toContain('/Users/charlie');
    expect(unquoted).not.toContain('fileserver');
  });
});

describe('video_to_animation safety: cross-project isolation, cancellation, genuine detections & reversible undo', () => {
  beforeEach(() => {
    disk.clear();
    removeError = null;
    setPermissionGuard(null);
    mockState.mode = 'edit';
    mockState.navigating = false;
    mockState.project = { dir: '/proj-a', project: { assistantDeny: [] } };
    activeDoc = makeDoc([
      {
        id: 'hero-1',
        name: 'Hero',
        tags: [],
        components: { [C3D.Transform3D]: makeTransform3D() },
      },
    ]);
    vi.clearAllMocks();
  });

  afterEach(() => {
    setPermissionGuard(null);
    vi.restoreAllMocks();
  });

  it('aborts cleanly with zero writes if the open project switches during async extraction', async () => {
    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'walk-cycle',
      target: 'Hero',
    }))!;

    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      // Simulate user opening Project B while async video inference is running!
      mockState.project = { dir: '/proj-b', project: { assistantDeny: [] } };
      activeDoc = makeDoc([]);
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });

    await expect(proposal.apply()).rejects.toThrow(/project changed/i);
    expect(saveMocapClip).not.toHaveBeenCalled();
    expect(mockFs.write).not.toHaveBeenCalled();
    expect(disk.size).toBe(0);
  });

  it('aborts cleanly with zero writes when cancelled via AbortSignal mid-extraction', async () => {
    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'cancelled-clip',
      target: 'Hero',
    }))!;

    const ctl = new AbortController();
    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      expect(opts?.signal).toBe(ctl.signal);
      ctl.abort();
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });

    await expect(proposal.apply(ctl.signal)).rejects.toThrow(/cancelled/i);
    expect(saveMocapClip).not.toHaveBeenCalled();
    expect(mockFs.write).not.toHaveBeenCalled();
    expect(disk.size).toBe(0);
    expect(activeDoc.getEntity('hero-1')!.components.mocapAvatar).toBeUndefined();
  });

  it('aborts cleanly with zero writes if target node disappears or permissions are revoked mid-extraction', async () => {
    const proposal1 = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'missing-node-clip',
      target: 'Hero',
    }))!;

    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      activeDoc.entities.length = 0; // Target node deleted during extraction
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });

    await expect(proposal1.apply()).rejects.toThrow(/no longer exists/i);
    expect(saveMocapClip).not.toHaveBeenCalled();
    expect(disk.size).toBe(0);

    // Restore node and test permission revocation
    activeDoc = makeDoc([{ id: 'hero-1', name: 'Hero', tags: [], components: { [C3D.Transform3D]: makeTransform3D() } }]);
    const proposal2 = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'revoked-clip',
      target: 'Hero',
    }))!;
    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      setPermissionGuard(() => 'Look only permission revoked writes.');
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });

    await expect(proposal2.apply()).rejects.toThrow(/Look only/i);
    expect(saveMocapClip).not.toHaveBeenCalled();
    expect(disk.size).toBe(0);
  });

  it('rejects when tracker reports zero genuine in-window detections even if clip frames carried forward bones', async () => {
    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'carried-forward-only',
      startSec: 0.4,
      endSec: 0.9,
    }))!;

    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      opts?.onStats?.(makeStats({ bodyDetections: 0, detectedFrames: 0 }));
      return makeSampleRawClip(clipName);
    });

    await expect(proposal.apply()).rejects.toThrow(/No human pose was detected/i);
    expect(saveMocapClip).not.toHaveBeenCalled();
    expect(disk.size).toBe(0);
  });

  it('captures exact raw bytes of an existing malformed file before overwriting and restores them byte-for-byte on undo', async () => {
    const clipFile = '/proj-a/assets/mocap/existing-clip.mocap.json';
    const malformedOriginal = new TextEncoder().encode('{ not valid json !!! custom-user-draft \n');
    disk.set(clipFile, malformedOriginal.slice());

    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'existing-clip',
      target: 'Hero',
    }))!;

    expect(proposal.lines.join(' ')).toContain('Replaces existing file');

    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });

    await proposal.apply();
    expect(activeDoc.getEntity('hero-1')!.components.mocapAvatar).toBeDefined();
    expect(new TextDecoder().decode(disk.get(clipFile)!)).toContain('"name": "existing-clip"');

    const undone = await proposal.undo!();
    expect(undone).toBe(true);
    expect(Array.from(disk.get(clipFile)!)).toEqual(Array.from(malformedOriginal));
    expect(activeDoc.getEntity('hero-1')!.components.mocapAvatar).toBeUndefined();
    expect(loadMocapAssets).toHaveBeenCalled();
  });

  it('refuses to clobber intervening manual edits on undo', async () => {
    const clipFile = '/proj-a/assets/mocap/edited-clip.mocap.json';
    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'edited-clip',
      target: 'Hero',
    }))!;

    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });

    await proposal.apply();
    // Simulate user manually editing the clip file after apply
    const manualEdit = new TextEncoder().encode('{"manual":"keep me"}');
    disk.set(clipFile, manualEdit.slice());

    const undone = await proposal.undo!();
    expect(undone).toBe(false);
    expect(Array.from(disk.get(clipFile)!)).toEqual(Array.from(manualEdit));
    expect(activeDoc.getEntity('hero-1')!.components.mocapAvatar).toBeDefined();
    expect(notify).toHaveBeenCalledWith('warn', expect.stringContaining('modified or removed'));
  });

  it('propagates deletion failures on undo instead of swallowing them', async () => {
    const clipFile = '/proj-a/assets/mocap/fail-del.mocap.json';
    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'fail-del',
      target: 'Hero',
    }))!;

    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });

    await proposal.apply();
    expect(disk.has(clipFile)).toBe(true);

    removeError = new Error('EACCES: permission denied');
    await expect(proposal.undo!()).rejects.toThrow(/EACCES/);
    // Scene assignment was not undone because file deletion failed
    expect(activeDoc.getEntity('hero-1')!.components.mocapAvatar).toBeDefined();
  });

  it('revalidates cancellation/mode/permissions after saveMocapClip, rolls back disk write, and never reports skipped target assignments', async () => {
    const clipFile = '/proj-a/assets/mocap/abort-during-save.mocap.json';
    const preBytes = new TextEncoder().encode('{"original":"preserve-me"}');
    disk.set(clipFile, preBytes.slice());

    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'abort-during-save',
      target: 'Hero',
    }))!;

    const ac = new AbortController();
    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });

    // Simulate abort arriving while saveMocapClip is awaiting disk I/O
    saveMocapClip.mockImplementationOnce(async (clip: MocapClip) => {
      await mockFs.write(clipFile, JSON.stringify(clip, null, 2));
      ac.abort();
      return clip;
    });

    await expect(proposal.apply(ac.signal)).rejects.toThrow(/cancelled/i);
    // Original file bytes rolled back cleanly and target entity untouched
    expect(Array.from(disk.get(clipFile)!)).toEqual(Array.from(preBytes));
    expect(activeDoc.getEntity('hero-1')!.components.mocapAvatar).toBeUndefined();

    // Simulate target losing Transform3D during saveMocapClip (new file rolled back & error thrown)
    const clipFile2 = '/proj-a/assets/mocap/lost-transform.mocap.json';
    const proposal2 = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'lost-transform',
      target: 'Hero',
    }))!;
    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });
    saveMocapClip.mockImplementationOnce(async (clip: MocapClip) => {
      await mockFs.write(clipFile2, JSON.stringify(clip, null, 2));
      delete activeDoc.getEntity('hero-1')!.components[C3D.Transform3D];
      return clip;
    });

    await expect(proposal2.apply()).rejects.toThrow(/no longer exists/i);
    expect(disk.has(clipFile2)).toBe(false);
    expect(activeDoc.getEntity('hero-1')!.components.mocapAvatar).toBeUndefined();
  });

  it('does not treat EACCES on pre-write readBinary as missing file, and rechecks doc.history.top after async disk undo', async () => {
    // 1. EACCES during pre-write read must fail rather than pretending the file does not exist
    const origReadBinary = mockFs.readBinary.getMockImplementation()!;
    mockFs.readBinary.mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    await expect(
      prepareVideoToAnimation('video_to_animation', {
        video: 'assets/video/walk.mp4',
        name: 'locked-clip',
        target: 'Hero',
      }),
    ).rejects.toThrow(/EACCES/);
    mockFs.readBinary.mockImplementation(origReadBinary);

    // 2. Concurrent scene edit arriving during async disk delete in undo() must NOT be reverted by doc.undo()
    const clipFile = '/proj-a/assets/mocap/race-undo.mocap.json';
    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'race-undo',
      target: 'Hero',
    }))!;
    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, clipName, _p, _fps, opts) => {
      opts?.onStats?.(makeStats());
      return makeSampleRawClip(clipName);
    });
    await proposal.apply();
    expect(disk.has(clipFile)).toBe(true);

    deleteMocapClip.mockImplementationOnce(async (name: string) => {
      await mockFs.remove(`/proj-a/assets/mocap/${name}.mocap.json`);
      // User makes a newer scene edit while disk deletion is in flight
      activeDoc.updateEntities(['hero-1'], 'User manual rename', (e) => {
        e.name = 'RenamedHero';
      });
    });

    const undone = await proposal.undo!();
    expect(undone).toBe(false);
    expect(disk.has(clipFile)).toBe(false);
    expect(activeDoc.getEntity('hero-1')!.name).toBe('RenamedHero');
  });

  it('recomputes detectedFrames strictly inside the auto-trimmed window and sets hasBody/hasFace from real detections in full mode', async () => {
    // 3-second clip with an idle lead-in [0..0.6s], two clean 0.9s walk cycles [0.6..2.4s], and outro [2.4..3.0s],
    // where only body detections (0 face detections) occurred in full mode.
    const frames: MocapClip['frames'] = [];
    const frameDetections: NonNullable<VideoTrackStats['frameDetections']> = [];
    for (let i = 0; i <= 30; i++) {
      const t = Math.round(i * 0.1 * 1000) / 1000;
      const angle =
        t < 0.6
          ? 0.9 - t
          : t > 2.4
            ? -0.8
            : Math.sin(((t - 0.6) / 0.9) * Math.PI * 2) * 0.35;
      frames.push({
        t,
        bones: {
          hips: [0, 0, 0, 1],
          leftUpperLeg: [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)],
        },
      });
      frameDetections.push({ t, body: true, face: false, hands: false });
    }
    const rawClip: MocapClip = {
      schemaVersion: 1,
      name: 'full-body-only',
      captureMode: 'full',
      fps: 10,
      duration: 3.0,
      hasBody: true,
      hasFace: true,
      hasHands: false,
      loop: true,
      trimStart: 0,
      trimEnd: 3.0,
      audioOffset: 0,
      frames,
    };

    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'full-body-only',
      mode: 'full',
      autoTrimLoop: true,
      loop: true,
      target: 'Hero',
    }))!;

    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, _clipName, _p, _fps, opts) => {
      opts?.onStats?.(
        makeStats({
          windowFrames: frames.length,
          bodyDetections: frames.length,
          faceDetections: 0,
          detectedFrames: frames.length,
          frameDetections,
          sourceDuration: 3.0,
          windowStart: 0,
          windowEnd: 3.0,
        }),
      );
      return rawClip;
    });

    const out = JSON.parse(await proposal.apply()) as {
      frames: number;
      detectedFrames: number;
      hasBody: boolean;
      hasFace: boolean;
      autoDetected: boolean;
      startSec: number;
      endSec: number;
    };
    expect(out.autoDetected).toBe(true);
    // Count must only include frames inside the auto-trimmed window (strictly fewer than all 31 raw frames!)
    const expectedInWindow = frameDetections.filter(
      (fd) => fd.t >= out.startSec - 1e-4 && fd.t <= out.endSec + 1e-4 && fd.body,
    ).length;
    expect(out.detectedFrames).toBe(expectedInWindow);
    expect(out.detectedFrames).toBeLessThan(frames.length);
    // Full mode with 0 face detections must NOT claim hasFace: true
    expect(out.hasBody).toBe(true);
    expect(out.hasFace).toBe(false);
    const saved = JSON.parse(new TextDecoder().decode(disk.get('/proj-a/assets/mocap/full-body-only.mocap.json')!)) as MocapClip;
    expect(saved.hasBody).toBe(true);
    expect(saved.hasFace).toBe(false);
  });

  it('treats a full-mode capture with only face detections as a face overlay without clearing modelClip or enabling body tracking', async () => {
    activeDoc = makeDoc([
      {
        id: 'hero-1',
        name: 'Hero',
        tags: [],
        components: {
          [C3D.Transform3D]: makeTransform3D(),
          [C3D.Mesh3D]: { shape: 'model', modelUrl: 'assets/models/hero.glb', modelClip: 'Idle' },
        },
      },
    ]);

    const faceOnlyFullClip: MocapClip = {
      schemaVersion: 1,
      name: 'full-face-only',
      captureMode: 'full',
      fps: 10,
      duration: 1.0,
      hasBody: true,
      hasFace: true,
      hasHands: false,
      loop: true,
      trimStart: 0,
      trimEnd: 1.0,
      audioOffset: 0,
      frames: [
        { t: 0, bones: {}, blendshapes: { jawOpen: 0.2 } },
        { t: 0.5, bones: {}, blendshapes: { jawOpen: 0.7 } },
        { t: 1.0, bones: {}, blendshapes: { jawOpen: 0.2 } },
      ],
    };

    const proposal = (await prepareVideoToAnimation('video_to_animation', {
      video: 'assets/video/walk.mp4',
      name: 'full-face-only',
      mode: 'full',
      loop: true,
      target: 'Hero',
    }))!;

    vi.spyOn(MocapTracker.prototype, 'trackVideoFile').mockImplementationOnce(async (_blob, _clipName, _p, _fps, opts) => {
      opts?.onStats?.(
        makeStats({
          windowFrames: 3,
          bodyDetections: 0,
          faceDetections: 3,
          detectedFrames: 3,
          frameDetections: [
            { t: 0, body: false, face: true, hands: false },
            { t: 0.5, body: false, face: true, hands: false },
            { t: 1.0, body: false, face: true, hands: false },
          ],
          sourceDuration: 1.0,
          windowStart: 0,
          windowEnd: 1.0,
        }),
      );
      return faceOnlyFullClip;
    });

    const out = JSON.parse(await proposal.apply()) as { hasBody: boolean; hasFace: boolean };
    expect(out.hasBody).toBe(false);
    expect(out.hasFace).toBe(true);

    const hero = activeDoc.getEntity('hero-1')!;
    expect((hero.components[C3D.Mesh3D] as { modelClip?: string }).modelClip).toBe('Idle');
    const avatar = hero.components.mocapAvatar as Record<string, unknown>;
    expect(avatar.faceClipName).toBe('full-face-only');
    expect(avatar.clipName).toBeUndefined();
    expect(avatar.trackFace).toBe(true);
    expect(avatar.trackBody).toBe(false);
  });
});
