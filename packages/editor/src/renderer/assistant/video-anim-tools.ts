import {
  C3D,
  MocapClipSchema,
  MocapTracker,
  makeMesh3D,
  makeTransform3D,
  mocapHub,
  trimAndLoopMocapClip,
  type EntityData,
  type Mesh3D,
  type MocapCaptureMode,
  type MocapClip,
} from '@tilewright/runtime';
import { store } from '../app/store';
import type { EditorDoc } from '../model/doc';
import { transform3DOf as transformOf } from '../../shared/scene3d-data';
import { assistantFiles } from '../project/assistant-files';
import { safeClipName } from '../project/mocap';
import { fail, json, requireEditing, type Proposal } from './tool-core';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const VIDEO_EXT = /\.(mp4|webm)$/i;

export interface ParsedVideoToAnimArgs {
  video: string;
  clipName: string;
  mode: MocapCaptureMode;
  startSec?: number;
  endSec?: number;
  loop: boolean;
  autoTrimLoop: boolean;
  crossfadeSec?: number;
  fps: number;
  target?: string;
}

export function sanitizeAnimationClipName(raw: string): string {
  const cleaned = safeClipName(raw);
  if (!cleaned || WINDOWS_RESERVED.test(cleaned)) {
    return fail(`"${raw}" is not a valid animation clip name. Use letters, numbers, - or _.`);
  }
  return cleaned;
}

export function validateVideoToAnimationInput(input: Record<string, unknown>): ParsedVideoToAnimArgs {
  const video = String(input.video ?? '').trim();
  if (!video || !VIDEO_EXT.test(video)) {
    fail('Video input must be a .mp4 or .webm file inside the open project.');
  }
  const rawName = String(input.name ?? '').trim();
  if (!rawName) fail('Provide a clip name.');
  const clipName = sanitizeAnimationClipName(rawName);
  const mode = (input.mode === 'full' || input.mode === 'face' || input.mode === 'body' ? input.mode : 'body') as MocapCaptureMode;
  const startSec = typeof input.startSec === 'number' && Number.isFinite(input.startSec) ? input.startSec : undefined;
  const endSec = typeof input.endSec === 'number' && Number.isFinite(input.endSec) ? input.endSec : undefined;
  if (startSec !== undefined && startSec < 0) fail('startSec must be >= 0.');
  if (endSec !== undefined && endSec <= 0) fail('endSec must be > 0.');
  if (startSec !== undefined && endSec !== undefined && endSec <= startSec + 0.05) {
    fail('endSec must be at least 0.05s greater than startSec.');
  }
  const loop = input.loop !== false;
  const autoTrimLoop = input.autoTrimLoop === true;
  const crossfadeSec = typeof input.crossfadeSec === 'number' && Number.isFinite(input.crossfadeSec) ? input.crossfadeSec : undefined;
  if (crossfadeSec !== undefined && (crossfadeSec < 0 || crossfadeSec > 2)) {
    fail('crossfadeSec must be between 0 and 2 seconds.');
  }
  const fpsRaw = typeof input.fps === 'number' && Number.isFinite(input.fps) ? Math.round(input.fps) : 24;
  const fps = Math.max(5, Math.min(30, fpsRaw));
  const target = typeof input.target === 'string' && input.target.trim() ? input.target.trim() : undefined;

  return { video, clipName, mode, startSec, endSec, loop, autoTrimLoop, crossfadeSec, fps, target };
}

function findNode3D(doc: EditorDoc, ref: string): EntityData {
  const id = doc.getEntity(ref);
  if (id && transformOf(id)) return id;
  const matches = doc.entities.filter((e) => e.name === ref && transformOf(e));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) return fail(`Several 3D nodes are named "${ref}". Use an ID from list_3d_nodes.`);
  return fail(`No 3D node matches "${ref}". Use list_3d_nodes to see the available IDs.`);
}

function countDetectedFrames(clip: MocapClip, mode: MocapCaptureMode): number {
  let count = 0;
  for (const f of clip.frames) {
    const hasBones = Object.keys(f.bones).length > 0;
    const hasFace = Object.keys(f.blendshapes ?? {}).length > 0;
    if (mode === 'face' ? hasFace || hasBones : hasBones || hasFace) count++;
  }
  return count;
}

export async function prepareVideoToAnimation(name: string, input: Record<string, unknown>): Promise<Proposal | null> {
  if (name !== 'video_to_animation') return null;
  const doc = requireEditing();
  const project = store.state.project;
  if (!project) return fail('No project is open.');

  const parsed = validateVideoToAnimationInput(input);
  const files = assistantFiles(project);

  // Validate video path containment, symlink rejection, extension, existence, and size before proposing.
  const videoMeta = await files.checkVideo(parsed.video).catch((e: unknown) => {
    const msg = (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
    return fail(msg);
  });

  const clipRelPath = `assets/mocap/${parsed.clipName}.mocap.json`;
  await files.check(clipRelPath).catch((e: unknown) => {
    const msg = (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
    return fail(msg);
  });

  const targetNode = parsed.target ? findNode3D(doc, parsed.target) : undefined;
  const previousClip = mocapHub.getClip(parsed.clipName) ? structuredClone(mocapHub.getClip(parsed.clipName)!) : null;
  const sizeMiB = (videoMeta.size / (1024 * 1024)).toFixed(2);

  const trimDesc =
    parsed.startSec !== undefined || parsed.endSec !== undefined
      ? `Trim: ${parsed.startSec ?? 0}s – ${parsed.endSec !== undefined ? `${parsed.endSec}s` : 'end'}`
      : parsed.autoTrimLoop
        ? 'Trim: auto-detect repeating motion cycle'
        : 'Trim: full video';

  const lines = [
    `Source video: ${parsed.video} (${sizeMiB} MiB, ${videoMeta.mime})`,
    `Output clip: ${clipRelPath} (${parsed.mode} mode, ${parsed.fps} fps, ${parsed.loop ? 'seamless SLERP loop' : 'non-looping'})`,
    trimDesc,
    ...(previousClip ? [`Replaces existing clip "${parsed.clipName}" (undo restores previous clip).`] : []),
    ...(targetNode ? [`Assigns clip to 3D node "${targetNode.name}" (${targetNode.id}).`] : []),
  ];

  let historyTop: typeof doc.history.top;
  let appliedClipName: string | null = null;
  const title = `Convert video "${parsed.video}" to animation "${parsed.clipName}"`;

  return {
    tool: 'video_to_animation',
    title,
    lines,
    async apply() {
      if (requireEditing() !== doc || store.state.project?.dir !== project.dir) {
        return fail('The project or scene changed. Request this conversion again.');
      }
      const targetNow = parsed.target ? findNode3D(doc, parsed.target) : undefined;
      const bytes = await files.readVideo(parsed.video).catch((e: unknown) => {
        const msg = (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
        return fail(msg);
      });
      const blob = new Blob([bytes.slice()], { type: videoMeta.mime });

      const tracker = new MocapTracker({
        trackBody: parsed.mode !== 'face',
        trackFace: parsed.mode !== 'body',
        trackHands: false,
        mirror: false,
        upperBodyOnly: false,
        smoothing: 0.45,
        stability: 0.6,
      });

      let rawClip: MocapClip;
      try {
        rawClip = await tracker.trackVideoFile(blob, parsed.clipName, undefined, parsed.fps, {
          startSec: parsed.startSec,
          endSec: parsed.endSec,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return fail(`Could not extract animation from "${parsed.video}": ${msg}`);
      } finally {
        tracker.dispose();
      }

      const detectedFrames = countDetectedFrames(rawClip, parsed.mode);
      if (detectedFrames === 0) {
        return fail(
          `No human ${parsed.mode === 'face' ? 'face' : 'pose'} was detected in "${parsed.video}". Make sure a person is clearly visible in the video.`,
        );
      }

      if (parsed.startSec !== undefined && parsed.startSec >= rawClip.duration) {
        return fail(`startSec (${parsed.startSec}s) is past the end of the video (${rawClip.duration.toFixed(2)}s).`);
      }

      const processed = trimAndLoopMocapClip(rawClip, {
        startSec: parsed.startSec,
        endSec: parsed.endSec,
        loop: parsed.loop,
        autoTrimLoop: parsed.autoTrimLoop,
        crossfadeSec: parsed.crossfadeSec,
      });

      const finalClip: MocapClip = MocapClipSchema.parse({
        ...processed.clip,
        name: parsed.clipName,
        captureMode: parsed.mode,
        hasBody: parsed.mode !== 'face',
        hasFace: parsed.mode !== 'body',
      });

      const saved = await store.saveMocapClip(finalClip);
      if (!saved) return fail('Could not save the generated animation clip.');
      appliedClipName = saved.name;

      if (targetNow) {
        const before = doc.history.top;
        doc.updateEntities([targetNow.id], title, (e) => {
          if (!e.components[C3D.Transform3D]) {
            e.components[C3D.Transform3D] = makeTransform3D();
          }
          if (!e.components[C3D.Mesh3D]) {
            e.components[C3D.Mesh3D] = makeMesh3D({ shape: 'humanoid' });
          } else if (parsed.mode !== 'face') {
            const mesh = e.components[C3D.Mesh3D] as Mesh3D;
            if (mesh.modelClip) {
              const nextMesh = { ...mesh };
              delete nextMesh.modelClip;
              e.components[C3D.Mesh3D] = nextMesh;
            }
          }
          const prev = (e.components.mocapAvatar as Record<string, unknown> | undefined) ?? {};
          e.components.mocapAvatar = {
            trackBody: parsed.mode !== 'face',
            trackHands: false,
            mirror: false,
            upperBodyOnly: false,
            rootMotion: true,
            smoothing: 0.45,
            playbackSpeed: 1,
            playClipAudio: true,
            autoStartCamera: false,
            ...prev,
            source: 'clip',
            loop: saved.loop,
            ...(parsed.mode === 'face'
              ? { faceClipName: saved.name, trackFace: true }
              : { clipName: saved.name, trackBody: true, trackFace: parsed.mode === 'full' ? true : Boolean(prev.faceClipName) }),
          };
        });
        if (doc.history.top !== before) historyTop = doc.history.top;
      }

      return json({
        clipName: saved.name,
        clipPath: `assets/mocap/${saved.name}.mocap.json`,
        mode: saved.captureMode,
        fps: saved.fps,
        frames: saved.frames.length,
        detectedFrames,
        duration: saved.duration,
        startSec: processed.startSec,
        endSec: processed.endSec,
        loop: saved.loop,
        loopBlended: processed.loopBlended,
        autoDetected: processed.autoDetected,
        seamBeforeRad: processed.seamBeforeRad,
        seamAfterRad: processed.seamAfterRad,
        ...(targetNow ? { targetId: targetNow.id, targetName: targetNow.name } : {}),
      });
    },
    async undo() {
      if (store.state.project?.dir !== project.dir || store.state.mode !== 'edit') return false;
      if (historyTop) {
        if (store.doc !== doc || doc.history.top !== historyTop) return false;
        doc.undo();
      }
      if (appliedClipName) {
        if (previousClip) {
          await store.saveMocapClip(previousClip);
        } else {
          await store.deleteMocapClip(appliedClipName);
        }
      }
      return true;
    },
  };
}
