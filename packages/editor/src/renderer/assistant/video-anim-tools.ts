import {
  C3D,
  MocapClipSchema,
  MocapTracker,
  makeMesh3D,
  makeTransform3D,
  trimAndLoopMocapClip,
  type EntityData,
  type Mesh3D,
  type MocapCaptureMode,
  type MocapClip,
  type VideoTrackStats,
} from '@tilewright/runtime';
import { store } from '../app/store';
import type { EditorDoc } from '../model/doc';
import { transform3DOf as transformOf } from '../../shared/scene3d-data';
import { assistantFiles } from '../project/assistant-files';
import { deleteMocapClip as deleteMocapClipFile, readMocapClipRawBytes, safeClipName, writeMocapClipRawBytes } from '../project/mocap';
import { checkPermissionGuard, fail, json, requireEditing, type Proposal } from './tool-core';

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

/** Remove Electron IPC wrappers and native absolute host paths from filesystem/tool errors returned to AI/MCP clients. */
export function sanitizeVideoToolError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err))
    .replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
  return raw
    // Quoted native paths in Node ErrnoException messages, e.g. open '/home/user/...' or 'C:\Users\...'
    .replace(/['"`](?:[A-Za-z]:[\\/][^'"`]+|\\\\[^'"`]+|\/(?:[^'"`\s/]+\/)+[^'"`]*)['"`]/g, "'[project path]'")
    // Unquoted Windows drive paths (C:\... or C:/...) and UNC paths (\\server\share\...)
    .replace(/\b[A-Za-z]:[\\/][^\s,;'")]+/g, '[project path]')
    .replace(/\\\\[^\s\\,;'"]+\\[^\s,;'")]+/g, '[project path]')
    // Unquoted POSIX absolute host paths with >= 2 segments (e.g. /home/alice/project/foo.mp4, /tmp/foo/bar)
    .replace(/(^|[\s:(,])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/g, '$1[project path]');
}

function bytesEqual(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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

export function countDetectedFrames(clip: MocapClip, mode: MocapCaptureMode): number {
  let count = 0;
  for (const f of clip.frames) {
    const hasBones = Object.keys(f.bones).length > 0;
    const hasFace = Object.keys(f.blendshapes ?? {}).length > 0;
    if (mode === 'face' ? hasFace : mode === 'body' ? hasBones : hasBones || hasFace) count++;
  }
  return count;
}

export async function prepareVideoToAnimation(name: string, input: Record<string, unknown>): Promise<Proposal | null> {
  if (name !== 'video_to_animation') return null;
  const doc = requireEditing();
  const project = store.state.project;
  if (!project) return fail('No project is open.');

  const expectedProjectDir = project.dir;
  const parsed = validateVideoToAnimationInput(input);
  const files = assistantFiles(project);

  // Validate video path containment, symlink rejection, extension, existence, and size before proposing.
  const videoMeta = await files.checkVideo(parsed.video).catch((e: unknown) => fail(sanitizeVideoToolError(e)));

  const clipRelPath = `assets/mocap/${parsed.clipName}.mocap.json`;
  await files.check(clipRelPath).catch((e: unknown) => fail(sanitizeVideoToolError(e)));

  const targetNode = parsed.target ? findNode3D(doc, parsed.target) : undefined;
  const targetNodeId = targetNode?.id;
  // Inspect disk directly so pre-existing valid OR malformed clip files are detected accurately.
  const existingBytesAtPrepare = await readMocapClipRawBytes(expectedProjectDir, parsed.clipName).catch((e: unknown) =>
    fail(sanitizeVideoToolError(e)),
  );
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
    ...(existingBytesAtPrepare !== null ? [`Replaces existing file "${clipRelPath}" (undo restores exact previous bytes).`] : []),
    ...(targetNode ? [`Assigns clip to 3D node "${targetNode.name}" (${targetNode.id}).`] : []),
  ];

  let historyTop: typeof doc.history.top;
  let appliedClipName: string | null = null;
  let originalBytes: Uint8Array | null = null;
  let writtenBytes: Uint8Array | null = null;
  const title = `Convert video "${parsed.video}" to animation "${parsed.clipName}"`;

  const assertCanCommit = (signal?: AbortSignal): EntityData | undefined => {
    if (signal?.aborted) {
      return fail('The animation conversion was cancelled before anything was written.');
    }
    const denied = checkPermissionGuard('video_to_animation');
    if (denied) return fail(denied);
    if (store.state.navigating || store.state.project?.dir !== expectedProjectDir) {
      return fail('The open project changed. Nothing was written.');
    }
    if (store.state.mode !== 'edit') {
      return fail('The editor left Edit mode. Nothing was written.');
    }
    if (store.doc !== doc) {
      return fail('The open scene changed. Nothing was written.');
    }
    if (targetNodeId) {
      const liveTarget = doc.getEntity(targetNodeId);
      if (!liveTarget || !transformOf(liveTarget)) {
        return fail(`Target 3D node "${parsed.target}" no longer exists in the scene. Nothing was written.`);
      }
      return liveTarget;
    }
    return undefined;
  };

  return {
    tool: 'video_to_animation',
    title,
    lines,
    async apply(signal?: AbortSignal) {
      assertCanCommit(signal);

      const currentProject = store.state.project;
      if (!currentProject || currentProject.dir !== expectedProjectDir) {
        return fail('The open project changed. Nothing was written.');
      }
      const liveFiles = assistantFiles(currentProject);

      const bytes = await liveFiles.readVideo(parsed.video).catch((e: unknown) => fail(sanitizeVideoToolError(e)));
      assertCanCommit(signal);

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
      let trackStats: VideoTrackStats | null = null;
      try {
        rawClip = await tracker.trackVideoFile(blob, parsed.clipName, undefined, parsed.fps, {
          startSec: parsed.startSec,
          endSec: parsed.endSec,
          signal,
          onStats: (stats) => {
            trackStats = stats;
          },
        });
      } catch (e) {
        if (signal?.aborted) {
          return fail('The animation conversion was cancelled before anything was written.');
        }
        return fail(`Could not extract animation from "${parsed.video}": ${sanitizeVideoToolError(e)}`);
      } finally {
        tracker.dispose();
      }

      // Re-verify project, scene, target node, permissions, and cancellation after async inference!
      assertCanCommit(signal);

      const stats = trackStats as VideoTrackStats | null;
      const sourceDuration = stats ? stats.sourceDuration : rawClip.duration;
      if (parsed.startSec !== undefined && parsed.startSec >= sourceDuration) {
        return fail(`startSec (${parsed.startSec}s) is past the end of the video (${sourceDuration.toFixed(2)}s).`);
      }

      const rawDetectedFrames = stats ? stats.detectedFrames : countDetectedFrames(rawClip, parsed.mode);
      if (rawDetectedFrames === 0) {
        return fail(
          `No human ${parsed.mode === 'face' ? 'face' : 'pose'} was detected in "${parsed.video}". Make sure a person is clearly visible in the video.`,
        );
      }

      const processed = trimAndLoopMocapClip(rawClip, {
        startSec: parsed.startSec,
        endSec: parsed.endSec,
        loop: parsed.loop,
        autoTrimLoop: parsed.autoTrimLoop,
        crossfadeSec: parsed.crossfadeSec,
      });

      // Compute genuine detections strictly inside the final trimmed [startSec, endSec] window
      // so auto-trimmed frames are never counted and full-mode metadata reflects actual detections.
      let finalBodyDetections: number;
      let finalFaceDetections: number;
      let finalDetectedFrames: number;
      if (stats?.frameDetections) {
        let bodyHits = 0;
        let faceHits = 0;
        let modeHits = 0;
        for (const fd of stats.frameDetections) {
          if (fd.t < processed.startSec - 1e-4 || fd.t > processed.endSec + 1e-4) continue;
          if (fd.body) bodyHits++;
          if (fd.face) faceHits++;
          const hit =
            parsed.mode === 'body' ? fd.body : parsed.mode === 'face' ? fd.face : fd.body || fd.face;
          if (hit) modeHits++;
        }
        finalBodyDetections = parsed.mode !== 'face' ? bodyHits : 0;
        finalFaceDetections = parsed.mode !== 'body' ? faceHits : 0;
        finalDetectedFrames = modeHits;
      } else {
        const clipBodyFrames = countDetectedFrames(processed.clip, 'body');
        const clipFaceFrames = countDetectedFrames(processed.clip, 'face');
        const clipModeFrames = countDetectedFrames(processed.clip, parsed.mode);
        finalBodyDetections =
          parsed.mode !== 'face'
            ? stats
              ? Math.min(stats.bodyDetections, clipBodyFrames)
              : clipBodyFrames
            : 0;
        finalFaceDetections =
          parsed.mode !== 'body'
            ? stats
              ? Math.min(stats.faceDetections, clipFaceFrames)
              : clipFaceFrames
            : 0;
        finalDetectedFrames = stats ? Math.min(stats.detectedFrames, clipModeFrames) : clipModeFrames;
      }

      if (finalDetectedFrames === 0) {
        return fail(
          `No human ${parsed.mode === 'face' ? 'face' : 'pose'} was detected inside the trimmed range (${processed.startSec.toFixed(2)}s–${processed.endSec.toFixed(2)}s) of "${parsed.video}".`,
        );
      }

      const finalClip: MocapClip = MocapClipSchema.parse({
        ...processed.clip,
        name: parsed.clipName,
        captureMode: parsed.mode,
        hasBody: finalBodyDetections > 0,
        hasFace: finalFaceDetections > 0,
      });

      // Re-check project policy & destination containment right before disk write.
      assertCanCommit(signal);
      const commitProject = store.state.project;
      if (!commitProject || commitProject.dir !== expectedProjectDir) {
        return fail('The open project changed. Nothing was written.');
      }
      await assistantFiles(commitProject).check(clipRelPath).catch((e: unknown) => fail(sanitizeVideoToolError(e)));
      assertCanCommit(signal);

      // Capture exact pre-overwrite raw bytes directly from disk (handles malformed/unparsed files too).
      const preWriteBytes = await readMocapClipRawBytes(expectedProjectDir, parsed.clipName).catch((e: unknown) =>
        fail(sanitizeVideoToolError(e)),
      );
      assertCanCommit(signal);

      const saved = await store.saveMocapClip(finalClip, { expectedProjectDir, signal });
      if (!saved) {
        return fail('The project changed or the request was cancelled before the clip could be saved.');
      }
      const justWrittenBytes = new TextEncoder().encode(JSON.stringify(saved, null, 2));

      // Revalidate full commit invariants AFTER the async disk write. If cancellation, mode change,
      // navigation, permission revocation, or target loss occurred during save, roll back the clip file
      // instead of leaving an orphaned write or silently skipping/misreporting target assignment.
      let postSaveTarget: EntityData | undefined;
      try {
        postSaveTarget = assertCanCommit(signal);
      } catch (commitErr) {
        try {
          const onDisk = await readMocapClipRawBytes(expectedProjectDir, saved.name);
          if (bytesEqual(onDisk, justWrittenBytes)) {
            if (preWriteBytes !== null) {
              await writeMocapClipRawBytes(expectedProjectDir, saved.name, preWriteBytes);
            } else {
              await deleteMocapClipFile(expectedProjectDir, saved.name);
            }
            if (store.state.project?.dir === expectedProjectDir && !store.state.navigating) {
              await store.loadMocapAssets();
            }
          }
        } catch {
          // Best-effort rollback; still surface the commit failure below.
        }
        throw commitErr;
      }

      originalBytes = preWriteBytes ? preWriteBytes.slice() : null;
      writtenBytes = justWrittenBytes;
      appliedClipName = saved.name;

      let assignedTarget: EntityData | undefined;
      if (postSaveTarget) {
        const assignsBody = saved.hasBody;
        const before = doc.history.top;
        doc.updateEntities([postSaveTarget.id], title, (e) => {
          if (!e.components[C3D.Transform3D]) {
            e.components[C3D.Transform3D] = makeTransform3D();
          }
          if (!e.components[C3D.Mesh3D]) {
            e.components[C3D.Mesh3D] = makeMesh3D({ shape: 'humanoid' });
          } else if (assignsBody) {
            const mesh = e.components[C3D.Mesh3D] as Mesh3D;
            if (mesh.modelClip) {
              const nextMesh = { ...mesh };
              delete nextMesh.modelClip;
              e.components[C3D.Mesh3D] = nextMesh;
            }
          }
          const prev = (e.components.mocapAvatar as Record<string, unknown> | undefined) ?? {};
          e.components.mocapAvatar = {
            trackBody: assignsBody,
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
            ...(!assignsBody
              ? { faceClipName: saved.name, trackFace: true }
              : {
                  clipName: saved.name,
                  trackBody: true,
                  trackFace: saved.hasFace ? true : Boolean(prev.faceClipName),
                }),
          };
        });
        if (doc.history.top !== before) historyTop = doc.history.top;
        assignedTarget = postSaveTarget;
      }

      return json({
        clipName: saved.name,
        clipPath: `assets/mocap/${saved.name}.mocap.json`,
        mode: saved.captureMode,
        fps: saved.fps,
        frames: saved.frames.length,
        detectedFrames: finalDetectedFrames,
        hasBody: saved.hasBody,
        hasFace: saved.hasFace,
        duration: saved.duration,
        startSec: processed.startSec,
        endSec: processed.endSec,
        loop: saved.loop,
        loopBlended: processed.loopBlended,
        autoDetected: processed.autoDetected,
        seamBeforeRad: processed.seamBeforeRad,
        seamAfterRad: processed.seamAfterRad,
        ...(assignedTarget ? { targetId: assignedTarget.id, targetName: assignedTarget.name } : {}),
      });
    },
    async undo() {
      if (store.state.project?.dir !== expectedProjectDir || store.state.mode !== 'edit' || store.state.navigating) {
        return false;
      }
      if (historyTop) {
        if (store.doc !== doc || doc.history.top !== historyTop) return false;
      }
      if (appliedClipName) {
        // Refuse to clobber intervening manual edits to the clip file.
        const currentBytes = await readMocapClipRawBytes(expectedProjectDir, appliedClipName);
        if (!bytesEqual(currentBytes, writtenBytes)) {
          store.notify(
            'warn',
            `Cannot undo "${clipRelPath}" because the file was modified or removed after it was written.`,
          );
          return false;
        }
        // Re-verify scene history right before disk write too, so a concurrent scene edit doesn't leave partial state.
        if (
          store.state.project?.dir !== expectedProjectDir ||
          store.state.mode !== 'edit' ||
          store.state.navigating ||
          (historyTop && (store.doc !== doc || doc.history.top !== historyTop))
        ) {
          return false;
        }
        // Perform disk restore/delete first and propagate any filesystem failure instead of swallowing it.
        if (originalBytes !== null) {
          await writeMocapClipRawBytes(expectedProjectDir, appliedClipName, originalBytes);
          await store.loadMocapAssets();
        } else {
          await store.deleteMocapClip(appliedClipName, { expectedProjectDir });
        }
        appliedClipName = null;
        writtenBytes = null;
        originalBytes = null;
      }
      if (historyTop) {
        // Re-check project, mode, scene, and history top AFTER async disk I/O so we never undo a newer user edit.
        if (
          store.state.project?.dir !== expectedProjectDir ||
          store.state.mode !== 'edit' ||
          store.state.navigating ||
          store.doc !== doc ||
          doc.history.top !== historyTop
        ) {
          historyTop = undefined;
          store.notify(
            'warn',
            `Restored "${clipRelPath}", but the scene changed during undo so the scene edit was left untouched.`,
          );
          return false;
        }
        doc.undo();
      }
      historyTop = undefined;
      return true;
    },
  };
}
