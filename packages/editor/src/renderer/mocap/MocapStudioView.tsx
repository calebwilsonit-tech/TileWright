import { Icon } from '../components/Icons';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  AVATAR_PRESETS,
  FEATURED_BLENDSHAPES,
  GltfHumanoidAdapter,
  MOCAP_GESTURES,
  MocapClipPlayer,
  MocapTracker,
  ProceduralHumanoidAvatar,
  applyLooks3D,
  clipLoopSeam,
  detectBestLoopWindow,
  disposeObject3D,
  mergeMocapClips,
  mocapHub,
  trimAndLoopMocapClip,
  type HumanoidAppearance,
  type HumanoidPoseTarget,
  type MocapCaptureMode,
  type MocapClip,
  type MocapFrame,
  type TrackerStatus,
} from '@tilewright/runtime';
import { api, joinPath } from '../project/api';
import { resolveProjectAudioUrl } from '../project/mocap';
import { store, useApp } from '../app/store';

type PreviewModelSource = { kind: 'project'; path: string } | { kind: 'builtin'; key: string };

const BUILTIN_GLB_AVATARS: Record<string, { label: string; url: string }> = {
  'realistic-male': {
    label: 'Realistic Male (55-Bone + 52 Face)',
    url: new URL('../assets/models/realistic-male.glb', import.meta.url).href,
  },
};

/**
 * Built-in AI Face & Body Motion Capture Studio for Tilewright 3D.
 * - Live webcam tracking with neon 33-point body skeleton + 478-point face mesh + hand HUD
 * - Video file import (.mp4/.webm) -> full AI face+body mocap extraction
 * - Live Three.js 3D Avatar preview mimicking every expression & movement in real time
 * - Record, trim, scrub, preview, save `.mocap.json` clips to the project
 * - One-click send live tracking or recorded clips directly onto any 3D game character!
 */
export function MocapStudioView() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const previewHostRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const mocapClips = useApp((s) => s.mocapClips);
  const models3d = useApp((s) => s.models3d);
  const audioAssets = useApp((s) => s.audioAssets);
  const selection = useApp((s) => s.selection);

  const [status, setStatus] = useState<TrackerStatus>(mocapHub.status);
  const [error, setError] = useState<string>(mocapHub.tracker.errorMessage);
  const [cameras, setCameras] = useState<{ deviceId: string; label: string }[]>([]);
  const [cameraId, setCameraId] = useState('');
  const [fps, setFps] = useState(0);
  const [recording, setRecording] = useState(false);
  const [recDuration, setRecDuration] = useState(0);
  const [recFrames, setRecFrames] = useState(0);

  // 3 dedicated capture mechanics: Full (Face+Body), Body (step back), Face + Voice (close up)
  const [captureMode, setCaptureMode] = useState<MocapCaptureMode>(mocapHub.tracker.captureMode);
  const [recordMicAudio, setRecordMicAudio] = useState(false);
  const [pendingAudioBlob, setPendingAudioBlob] = useState<Blob | null>(null);
  const [pendingAudioPreviewUrl, setPendingAudioPreviewUrl] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Right column tab: Live AI Telemetry vs Track Merger (Combine Body + Face + Audio)
  const [rightTab, setRightTab] = useState<'telemetry' | 'merge'>('telemetry');
  const [mergeBodyClip, setMergeBodyClip] = useState('');
  const [mergeFaceClip, setMergeFaceClip] = useState('');
  const [mergeName, setMergeName] = useState('merged-performance');
  const [mergeFaceOffset, setMergeFaceOffset] = useState(0);
  const [mergeLoopBody, setMergeLoopBody] = useState(true);
  const [mergeFaceHead, setMergeFaceHead] = useState(true);
  const [mergeAudioOverride, setMergeAudioOverride] = useState('');

  // Tracking options
  const [trackBody, setTrackBody] = useState(mocapHub.tracker.options.trackBody);
  const [trackFace, setTrackFace] = useState(mocapHub.tracker.options.trackFace);
  const [trackHands, setTrackHands] = useState(mocapHub.tracker.options.trackHands);
  const [mirror, setMirror] = useState(mocapHub.tracker.options.mirror);
  const [upperBodyOnly, setUpperBodyOnly] = useState(mocapHub.tracker.options.upperBodyOnly);
  const [smoothing, setSmoothing] = useState(mocapHub.tracker.options.smoothing);
  const [headSensitivity, setHeadSensitivity] = useState(mocapHub.tracker.options.headSensitivity);
  const [depthTracking, setDepthTracking] = useState(mocapHub.tracker.options.depthTracking);
  const [armDepthGain, setArmDepthGain] = useState(mocapHub.tracker.options.armDepthGain);
  const [stability, setStability] = useState(mocapHub.tracker.options.stability);
  const [avatarPresetKey, setAvatarPresetKey] = useState<string>('cyber');
  const [previewModelSource, setPreviewModelSource] = useState<PreviewModelSource | null>(null);
  const [previewModelInfo, setPreviewModelInfo] = useState<string>('');
  const [previewAppearance, setPreviewAppearance] = useState<Partial<HumanoidAppearance>>(AVATAR_PRESETS.cyber!.appearance);

  // Live telemetry snapshot
  const [frame, setFrame] = useState<MocapFrame | null>(mocapHub.latestFrame);

  // Recorded / loaded clip editing & playback
  const [activeClip, setActiveClip] = useState<MocapClip | null>(null);
  const [clipUndoStack, setClipUndoStack] = useState<MocapClip[]>([]);
  const [clipName, setClipName] = useState('my-mocap-take');
  const [clipPlaying, setClipPlaying] = useState(false);
  const [clipTime, setClipTime] = useState(0);
  const [clipLoop, setClipLoop] = useState(true);
  const [clipSpeed, setClipSpeed] = useState(1);
  const [trimStartSec, setTrimStartSec] = useState(0);
  const [trimEndSec, setTrimEndSec] = useState(0);
  const [loopCrossfadeSec, setLoopCrossfadeSec] = useState(0.18);
  const [videoProgress, setVideoProgress] = useState<number | null>(null);

  const playerRef = useRef<MocapClipPlayer | null>(null);
  const avatarRef = useRef<HumanoidPoseTarget | null>(null);
  const clipPlayingRef = useRef(false);
  clipPlayingRef.current = clipPlaying;

  // Sync tracker options and lazily load any newly requested MediaPipe landmarker(s) during live capture
  useEffect(() => {
    void mocapHub.tracker
      .setConfig({
        trackBody,
        trackFace,
        trackHands,
        mirror,
        upperBodyOnly,
        smoothing,
        headSensitivity,
        depthTracking,
        armDepthGain,
        stability,
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }, [trackBody, trackFace, trackHands, mirror, upperBodyOnly, smoothing, headSensitivity, depthTracking, armDepthGain, stability]);

  // Enumerate cameras
  useEffect(() => {
    void MocapTracker.listCameras().then((list) => {
      setCameras(list);
      if (list[0] && !cameraId) setCameraId(list[0].deviceId);
    });
  }, []);

  // Subscribe to MocapTracker status & frames
  useEffect(() => {
    const offStatus = mocapHub.tracker.onStatus((s, err) => {
      setStatus(s);
      setError(err ?? '');
    });
    let lastUiUpdate = 0;
    const offFrame = mocapHub.tracker.onFrame((f) => {
      // Draw 2D AI skeleton/face overlay every frame
      const canvas = overlayRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) mocapHub.tracker.drawOverlay(ctx, canvas.width, canvas.height);
      }
      // Apply live pose to 3D avatar preview if not currently playing back a recorded clip
      if (!clipPlayingRef.current && avatarRef.current) {
        avatarRef.current.applyPose(f.pose, { body: trackBody || trackHands, face: trackFace, rootMotion: true });
      }
      // Throttle React telemetry re-renders to ~15fps so UI stays buttery smooth
      const now = performance.now();
      if (now - lastUiUpdate > 65) {
        lastUiUpdate = now;
        setFrame(f);
        setFps(mocapHub.tracker.fps);
        if (mocapHub.tracker.recording) {
          setRecDuration(mocapHub.tracker.recordedDuration);
          setRecFrames(mocapHub.tracker.recordedFrameCount);
        }
      }
    });
    return () => {
      offStatus();
      offFrame();
    };
  }, [trackBody, trackFace]);

  // Mount Three.js 3D Avatar Preview Stage
  useEffect(() => {
    const host = previewHostRef.current;
    if (!host) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setSize(Math.max(1, host.clientWidth), Math.max(1, host.clientHeight), false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f172a);
    scene.fog = new THREE.Fog(0x0f172a, 8, 22);

    const camera = new THREE.PerspectiveCamera(42, Math.max(1, host.clientWidth) / Math.max(1, host.clientHeight), 0.1, 60);
    camera.position.set(0, 1.45, 3.2);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.target.set(0, 1.05, 0);
    orbit.update();

    // Studio 3-point lighting
    scene.add(new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.85));
    const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.8);
    keyLight.position.set(2.5, 4.5, 3.5);
    keyLight.castShadow = true;
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.1);
    rimLight.position.set(-2.5, 3.0, -3.0);
    scene.add(rimLight);

    // Stage floor & grid
    const floor = new THREE.Mesh(
      new THREE.CylinderGeometry(2.6, 2.8, 0.08, 36),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7, metalness: 0.15 }),
    );
    floor.position.y = -0.04;
    floor.receiveShadow = true;
    scene.add(floor);
    const grid = new THREE.GridHelper(10, 20, 0x38bdf8, 0x1e293b);
    scene.add(grid);

    const avatarGroup = new THREE.Group();
    scene.add(avatarGroup);
    let disposed = false;

    const mountProcedural = (): void => {
      if (avatarRef.current) {
        avatarGroup.remove(avatarRef.current.root);
        avatarRef.current.dispose();
        avatarRef.current = null;
      }
      const avatar = new ProceduralHumanoidAvatar(previewAppearance);
      avatarGroup.add(avatar.root);
      avatarRef.current = avatar;
      setPreviewModelInfo('');
    };

    const builtinEntry = previewModelSource?.kind === 'builtin' ? BUILTIN_GLB_AVATARS[previewModelSource.key] : undefined;
    const projectAssetRel = previewModelSource?.kind === 'project' && store.state.project ? previewModelSource.path : null;

    if (builtinEntry || projectAssetRel) {
      setPreviewModelInfo('Loading 3D model…');
      const projectDir = store.state.project?.dir;
      void (async () => {
        try {
          let buffer: ArrayBuffer;
          if (builtinEntry) {
            const res = await fetch(builtinEntry.url);
            if (!res.ok) throw new Error(`Could not load ${builtinEntry.label} (${res.status}).`);
            buffer = await res.arrayBuffer();
          } else {
            const bytes = await api().fs.readBinary(joinPath(projectDir!, ...projectAssetRel!.split('/')));
            buffer = bytes.slice().buffer;
          }
          if (disposed) return;
          const loader = new GLTFLoader();
          const gltf = await loader.parseAsync(buffer, '');
          if (disposed) {
            disposeObject3D(gltf.scene);
            return;
          }
          applyLooks3D(gltf.scene);
          gltf.scene.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
              m.castShadow = true;
              m.receiveShadow = true;
            }
          });
          const adapter = new GltfHumanoidAdapter(gltf.scene);
          if (avatarRef.current) {
            avatarGroup.remove(avatarRef.current.root);
            avatarRef.current.dispose();
          }
          avatarGroup.add(adapter.root);
          avatarRef.current = adapter;
          setPreviewModelInfo(
            `${adapter.foundBones.length}/17 rig · ${adapter.totalBoneCount} bones (${adapter.fingerBoneCount} fingers) · ${adapter.foundMorphNames.length} morphs`,
          );
          if (playerRef.current) {
            const pose = playerRef.current.seek(playerRef.current.time);
            adapter.applyPose(pose, { body: true, face: true, rootMotion: true });
          }
        } catch (err) {
          if (disposed) return;
          setPreviewModelInfo(`Model load error: ${err instanceof Error ? err.message : String(err)}`);
          mountProcedural();
        }
      })();
    } else {
      mountProcedural();
    }

    const ro = new ResizeObserver(() => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w > 0 && h > 0) {
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
    });
    ro.observe(host);

    let raf = 0;
    let prev = performance.now();
    let lastScrubUi = 0;
    const loop = (now: number): void => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - prev) / 1000);
      prev = now;

      if (clipPlayingRef.current && playerRef.current && avatarRef.current) {
        const pose = playerRef.current.step(dt);
        avatarRef.current.applyPose(pose, { body: true, face: true, rootMotion: true });
        if (now - lastScrubUi > 50) {
          lastScrubUi = now;
          setClipTime(playerRef.current.time);
        }
      }
      orbit.update();
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      orbit.dispose();
      if (avatarRef.current) {
        avatarGroup.remove(avatarRef.current.root);
        avatarRef.current.dispose();
        avatarRef.current = null;
      }
      disposeObject3D(floor);
      disposeObject3D(grid);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [previewAppearance, previewModelSource]);

  const startWebcam = async (): Promise<void> => {
    setClipPlaying(false);
    try {
      await mocapHub.tracker.startWebcam(videoRef.current ?? undefined, cameraId || undefined);
      // Re-enumerate camera labels now that permission was granted
      const list = await MocapTracker.listCameras();
      setCameras(list);
    } catch {
      // error status already surfaced
    }
  };

  const startDemo = (): void => {
    setClipPlaying(false);
    mocapHub.tracker.startDemoMode();
  };

  const selectCaptureMode = (mode: MocapCaptureMode): void => {
    setCaptureMode(mode);
    mocapHub.tracker.setCaptureMode(mode);
    if (mode === 'body') {
      setTrackBody(true);
      setTrackFace(false);
      setTrackHands(true);
      setRecordMicAudio(false);
    } else if (mode === 'face') {
      setTrackBody(false);
      setTrackFace(true);
      setTrackHands(false);
      setRecordMicAudio(true);
    } else {
      setTrackBody(true);
      setTrackFace(true);
      setTrackHands(true);
    }
  };

  const stopPreviewAudio = (): void => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.currentTime = 0;
      previewAudioRef.current = null;
    }
  };

  const playPreviewAudioForClip = async (clip: MocapClip, localUrl?: string | null): Promise<void> => {
    stopPreviewAudio();
    let url = localUrl ?? null;
    if (!url && clip.audioAsset) {
      if (clip.audioAsset.startsWith('blob:') || clip.audioAsset.startsWith('data:')) {
        url = clip.audioAsset;
      } else if (store.state.project) {
        url = await resolveProjectAudioUrl(store.state.project.dir, clip.audioAsset);
      }
    }
    if (!url) return;
    try {
      const a = new Audio(url);
      a.playbackRate = clipSpeed;
      previewAudioRef.current = a;
      void a.play().catch(() => undefined);
    } catch {
      /* ignore */
    }
  };

  const stopTracking = (): void => {
    stopPreviewAudio();
    if (recording) {
      void mocapHub.tracker.stopRecordingWithAudio(clipName).then(({ clip, audioBlob }) => {
        setRecording(false);
        setPendingAudioBlob(audioBlob);
        const blobUrl = audioBlob ? URL.createObjectURL(audioBlob) : null;
        setPendingAudioPreviewUrl(blobUrl);
        loadClipForPreview(clip, blobUrl);
      });
    }
    mocapHub.tracker.stop();
  };

  const toggleRecord = async (): Promise<void> => {
    if (recording) {
      const { clip, audioBlob } = await mocapHub.tracker.stopRecordingWithAudio(clipName);
      setRecording(false);
      setPendingAudioBlob(audioBlob);
      if (pendingAudioPreviewUrl) URL.revokeObjectURL(pendingAudioPreviewUrl);
      const blobUrl = audioBlob ? URL.createObjectURL(audioBlob) : null;
      setPendingAudioPreviewUrl(blobUrl);
      loadClipForPreview(clip, blobUrl);
      store.notify(
        'info',
        `Recorded ${clip.frames.length} ${clip.captureMode.toUpperCase()} frames (${clip.duration.toFixed(1)}s)${audioBlob ? ' + synced voice audio!' : ''}. Click "Save Clip" to keep it!`,
      );
    } else {
      stopPreviewAudio();
      if (!mocapHub.isTracking) {
        startDemo();
      }
      setClipPlaying(false);
      setPendingAudioBlob(null);
      mocapHub.tracker.startRecording({ recordAudio: recordMicAudio });
      setRecDuration(0);
      setRecFrames(0);
      setRecording(true);
    }
  };

  const loadClipForPreview = (clip: MocapClip, localAudioUrl?: string | null, resetUndo = true): void => {
    setActiveClip(clip);
    if (resetUndo) setClipUndoStack([]);
    setClipName(clip.name);
    setClipLoop(clip.loop);
    setTrimStartSec(0);
    setTrimEndSec(Math.round(clip.duration * 100) / 100);
    const p = new MocapClipPlayer(clip, clip.loop);
    p.speed = clipSpeed;
    playerRef.current = p;
    setClipTime(0);
    setClipPlaying(true);
    void playPreviewAudioForClip(clip, localAudioUrl);
  };

  const applyTrimAndLoop = (): void => {
    if (!activeClip) return;
    const end = Math.min(activeClip.duration, Math.max(trimStartSec, trimEndSec || activeClip.duration));
    const res = trimAndLoopMocapClip(activeClip, {
      startSec: trimStartSec,
      endSec: end,
      loop: clipLoop,
      crossfadeSec: loopCrossfadeSec,
    });
    setClipUndoStack((prev) => [...prev.slice(-9), activeClip]);
    loadClipForPreview(res.clip, pendingAudioPreviewUrl, false);
    store.notify(
      'info',
      `Trimmed "${res.clip.name}" to ${res.startSec.toFixed(2)}s–${res.endSec.toFixed(2)}s (${res.clip.duration.toFixed(2)}s)${res.loopBlended ? ` with seamless SLERP loop (seam ${res.seamBeforeRad.toFixed(2)} → ${res.seamAfterRad.toFixed(2)} rad)` : ''}.`,
    );
  };

  const autoFindCycle = (): void => {
    if (!activeClip) return;
    const win = detectBestLoopWindow(activeClip);
    setTrimStartSec(Math.round(win.startSec * 100) / 100);
    setTrimEndSec(Math.round(win.endSec * 100) / 100);
    setClipLoop(true);
    store.notify('info', `Detected best repeating cycle: ${win.startSec.toFixed(2)}s – ${win.endSec.toFixed(2)}s (seam ${win.score.toFixed(2)} rad). Click "Apply Trim & Loop" to bake.`);
  };

  const undoClipTrim = (): void => {
    if (clipUndoStack.length === 0) return;
    const prev = clipUndoStack[clipUndoStack.length - 1]!;
    setClipUndoStack((s) => s.slice(0, -1));
    loadClipForPreview(prev, pendingAudioPreviewUrl, false);
  };

  const handleVideoImport = async (file: File): Promise<void> => {
    setClipPlaying(false);
    setVideoProgress(0);
    try {
      const baseName = file.name.replace(/\.[^.]+$/, '') || 'video-mocap';
      const clip = await mocapHub.tracker.trackVideoFile(file, baseName, (pct) => setVideoProgress(pct), 24);
      setVideoProgress(null);
      loadClipForPreview(clip);
      store.notify('info', `Extracted AI face & body mocap from "${file.name}" (${clip.frames.length} frames)!`);
    } catch (e) {
      setVideoProgress(null);
      store.notify('error', `Video tracking failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const saveActiveClip = async (): Promise<MocapClip | null> => {
    if (!activeClip) return null;
    const finalName = clipName.trim() || activeClip.name;
    let audioAsset = activeClip.audioAsset;
    if (pendingAudioBlob) {
      const savedAudio = await store.saveMocapAudio(finalName, pendingAudioBlob);
      if (savedAudio) audioAsset = savedAudio;
      setPendingAudioBlob(null);
    }
    const toSave: MocapClip = { ...activeClip, name: finalName, loop: clipLoop, ...(audioAsset ? { audioAsset } : {}) };
    const saved = await store.saveMocapClip(toSave);
    if (saved) setActiveClip(saved);
    return saved;
  };

  const sendClipToGame = async (): Promise<void> => {
    if (!activeClip) return;
    const saved = await saveActiveClip();
    if (!saved) return;
    if (saved.captureMode === 'face') {
      store.attachMocapToSelection({ source: 'clip', faceClipName: saved.name });
    } else {
      store.attachMocapToSelection({ source: 'clip', clipName: saved.name });
    }
  };

  const attachVoiceFileToActive = async (): Promise<void> => {
    if (!activeClip) return;
    const rel = await store.importVoiceAudio();
    if (!rel) return;
    const updated: MocapClip = { ...activeClip, audioAsset: rel };
    setActiveClip(updated);
    setPendingAudioBlob(null);
    void playPreviewAudioForClip(updated);
  };

  const runMergeClips = (): void => {
    const b = mocapHub.getClip(mergeBodyClip);
    const f = mocapHub.getClip(mergeFaceClip);
    if (!b || !f) {
      store.notify('warn', 'Pick both a Body clip and a Face clip to merge.');
      return;
    }
    const merged = mergeMocapClips(b, f, {
      name: mergeName.trim() || `${b.name}+${f.name}`,
      faceOffset: mergeFaceOffset,
      loopBodyToMatch: mergeLoopBody,
      faceControlsHead: mergeFaceHead,
      audioAsset: mergeAudioOverride || f.audioAsset || b.audioAsset,
      loop: false,
    });
    setPendingAudioBlob(null);
    loadClipForPreview(merged);
    store.notify('info', `Merged Body ("${b.name}") + Face ("${f.name}") into "${merged.name}" (${merged.duration.toFixed(1)}s)! Click Save Clip to keep it.`);
  };

  const sendLiveToGame = (): void => {
    store.attachMocapToSelection({ source: status === 'demo' ? 'demo' : 'live' });
  };

  /**
   * "Put Myself in the Game": captures a feathered webcam portrait aligned to your tracked face,
   * auto-samples your skin/hair/shirt colors, updates the 3D preview immediately, and puts YOU in the game!
   */
  const captureSelfAvatar = async (): Promise<void> => {
    const v = videoRef.current;
    if (!v || v.readyState < 2 || v.videoWidth === 0) {
      store.notify('warn', 'Start your Webcam AI first, look at the camera, then click "Put Myself in Game"!');
      return;
    }
    const vw = v.videoWidth;
    const vh = v.videoHeight;

    // Sample full frame onto scratch canvas to read exact face crop + colors
    const src = document.createElement('canvas');
    src.width = vw;
    src.height = vh;
    const sctx = src.getContext('2d')!;
    if (mirror) {
      sctx.translate(vw, 0);
      sctx.scale(-1, 1);
    }
    sctx.drawImage(v, 0, 0, vw, vh);

    // Find tight face bounding box from MediaPipe face or pose landmarks (or fallback to center)
    let cx = vw * 0.5;
    let cy = vh * 0.36;
    let boxSize = Math.min(vw, vh) * 0.42;
    const f = mocapHub.latestFrame;
    if (f?.rawFace2d && f.rawFace2d.length > 200) {
      let minX = 1, maxX = 0, minY = 1, maxY = 0;
      for (const lm of f.rawFace2d) {
        const x = mirror ? 1 - lm.x : lm.x;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (lm.y < minY) minY = lm.y;
        if (lm.y > maxY) maxY = lm.y;
      }
      cx = ((minX + maxX) * 0.5) * vw;
      cy = ((minY + maxY) * 0.5) * vh;
      boxSize = Math.max((maxX - minX) * vw, (maxY - minY) * vh) * 1.38;
    } else if (f?.rawPose2d && f.rawPose2d[0]) {
      const nose = f.rawPose2d[0];
      cx = (mirror ? 1 - nose.x : nose.x) * vw;
      cy = nose.y * vh;
    }

    const sampleHex = (px: number, py: number, fallback: number): number => {
      const sx = Math.max(4, Math.min(vw - 5, Math.round(px)));
      const sy = Math.max(4, Math.min(vh - 5, Math.round(py)));
      const d = sctx.getImageData(sx - 4, sy - 4, 9, 9).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) {
        r += d[i]!;
        g += d[i + 1]!;
        b += d[i + 2]!;
        n++;
      }
      if (!n) return fallback;
      return ((Math.round(r / n) & 0xff) << 16) | ((Math.round(g / n) & 0xff) << 8) | (Math.round(b / n) & 0xff);
    };

    const skinColor = sampleHex(cx + boxSize * 0.14, cy + boxSize * 0.04, 0xf1c29b);
    const hairColor = sampleHex(cx, cy - boxSize * 0.44, 0x261c17);
    const shirtColor = sampleHex(cx, Math.min(vh - 8, cy + boxSize * 0.85), 0x2563eb);

    // Draw feathered 512x512 face portrait texture cleanly centered
    const out = document.createElement('canvas');
    out.width = 512;
    out.height = 512;
    const octx = out.getContext('2d')!;
    octx.save();
    octx.beginPath();
    octx.ellipse(256, 256, 215, 240, 0, 0, Math.PI * 2);
    octx.clip();
    octx.drawImage(src, cx - boxSize * 0.5, cy - boxSize * 0.5, boxSize, boxSize, 0, 0, 512, 512);
    octx.restore();

    // Soft radial edge feather into skin tone
    const grad = octx.createRadialGradient(256, 256, 150, 256, 256, 248);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,1)');
    octx.globalCompositeOperation = 'destination-out';
    octx.fillStyle = grad;
    octx.fillRect(0, 0, 512, 512);

    const pngDataUrl = out.toDataURL('image/png');
    const nextApp: Partial<HumanoidAppearance> = {
      ...previewAppearance,
      skinColor,
      hairColor,
      shirtColor,
      faceTexture: pngDataUrl,
    };
    setPreviewModelSource(null);
    setPreviewAppearance(nextApp);
    await store.applyWebcamSelfAvatar({
      facePngDataUrl: pngDataUrl,
      skinColor,
      hairColor,
      shirtColor,
      name: 'Me',
    });
  };

  const scrub = (t: number): void => {
    setClipTime(t);
    if (playerRef.current && avatarRef.current) {
      const pose = playerRef.current.seek(t);
      avatarRef.current.applyPose(pose, { body: true, face: true, rootMotion: true });
    }
  };

  return (
    <div
      data-testid="mocap-studio"
      className="mocap-studio"
    >
      {/* LEFT COLUMN: Webcam / Video Input + Recording & Tracking Controls */}
      <div data-testid="mocap-left-col" className="mocap-col mocap-left">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}><Icon name="camera" size={13} /> AI Capture Input</h3>
          <span
            style={{
              fontSize: 11,
              padding: '2px 8px',
              borderRadius: 10,
              background:
                status === 'running'
                  ? 'rgba(34,197,94,0.2)'
                  : status === 'demo'
                    ? 'rgba(56,189,248,0.2)'
                    : status === 'error'
                      ? 'rgba(239,68,68,0.2)'
                      : 'rgba(148,163,184,0.18)',
              color: status === 'running' ? '#4ade80' : status === 'demo' ? '#38bdf8' : status === 'error' ? '#f87171' : '#94a3b8',
            }}
          >
            {status === 'running' ? `LIVE · ${fps} FPS` : status === 'loading' ? 'Loading AI models…' : status === 'demo' ? 'DEMO · 60 FPS' : status === 'error' ? 'Error' : 'Idle'}
          </span>
        </div>

        {/* Webcam Video + Neon Skeleton/Face Overlay */}
        <div
          style={{
            position: 'relative',
            width: '100%',
            aspectRatio: '4 / 3',
            borderRadius: 8,
            overflow: 'hidden',
            background: '#050810',
            border: recording ? '2px solid #ef4444' : '1px solid #334155',
          }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              transform: mirror ? 'scaleX(-1)' : undefined,
              opacity: status === 'running' ? 0.92 : 0.15,
            }}
          />
          <canvas
            ref={overlayRef}
            width={640}
            height={480}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
          />
          {status === 'idle' && (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, padding: 14, textAlign: 'center', fontSize: 12.5, opacity: 0.85 }}>
              <div>Start your webcam or import a video to track your <strong>face (52 expressions)</strong> & <strong>body (33 3D joints)</strong> in real time.</div>
            </div>
          )}
          {recording && (
            <div style={{ position: 'absolute', top: 8, left: 8, background: 'rgba(220,38,38,0.9)', color: '#fff', fontSize: 11.5, fontWeight: 700, padding: '2px 8px', borderRadius: 6 }}>
              ● REC {recDuration.toFixed(1)}s ({recFrames}f)
            </div>
          )}
        </div>

        {error && <div style={{ fontSize: 12, color: '#fca5a5', background: 'rgba(127,29,29,0.35)', padding: 8, borderRadius: 6 }}>{error}</div>}

        {cameras.length > 0 && (
          <select value={cameraId} onChange={(e) => setCameraId(e.target.value)} style={{ width: '100%' }}>
            {cameras.map((c) => (
              <option key={c.deviceId} value={c.deviceId}>{c.label}</option>
            ))}
          </select>
        )}

        {/* 3 Dedicated Capture Mechanics: Full, Body, Face + Voice */}
        <div
          className="specialist-tabs" data-testid="mocap-capture-modes"
          style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}
        >
          <button
            data-testid="btn-mode-full"
            className={captureMode === 'full' ? 'selected' : ''}
            style={{ fontSize: 11.5, padding: '5px 4px' }}
            onClick={() => selectCaptureMode('full')}
            title="Track both full body and facial expressions at the same time"
          >
            <Icon name="sparkles" size={13} /> Full
          </button>
          <button
            data-testid="btn-mode-body"
            className={captureMode === 'body' ? 'selected' : ''}
            style={{ fontSize: 11.5, padding: '5px 4px' }}
            onClick={() => selectCaptureMode('body')}
            title="Body-only mode: step far back for full-body motion capture at max FPS, then merge with a Face take!"
          >
            <Icon name="person" size={13} /> Body
          </button>
          <button
            data-testid="btn-mode-face"
            className={captureMode === 'face' ? 'selected' : ''}
            style={{ fontSize: 11.5, padding: '5px 4px' }}
            onClick={() => selectCaptureMode('face')}
            title="Face + Voice mode: sit close for razor-sharp 52-blendshape lip-sync + mic monologue recording!"
          >
            <Icon name="camera" size={13} /> Face
          </button>
        </div>

        <div style={{ fontSize: 11.5, opacity: 0.78, padding: '0 2px' }}>
          {captureMode === 'body'
            ? 'Step back so your whole body fits in frame — merge with a Face+Voice monologue later!'
            : captureMode === 'face'
              ? 'Sit close to the camera & mic to record razor-sharp lip-sync + a voice line or monologue!'
              : 'Captures both body motion and face expressions together in one take.'}
        </div>

        <label className="field check" style={{ margin: 0 }}>
          <input data-testid="chk-record-mic" type="checkbox" checked={recordMicAudio} onChange={(e) => setRecordMicAudio(e.target.checked)} />
          <span><Icon name="music" size={13} /> Record microphone audio (monologue / voice line)</span>
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button data-testid="btn-mocap-webcam" className="primary" onClick={() => void startWebcam()} disabled={status === 'loading'}>
            <Icon name="play" size={13} /> Start Webcam AI
          </button>
          <button data-testid="btn-mocap-demo" onClick={startDemo}>
            <Icon name="star" size={13} /> Demo Mode
          </button>
          <button
            data-testid="btn-mocap-record"
            style={recording ? { background: '#dc2626', color: '#fff', borderColor: '#ef4444' } : undefined}
            onClick={() => void toggleRecord()}
          >
            <Icon name={recording ? 'stop' : 'camera'} size={13} /> {recording ? 'Stop Recording' : recordMicAudio ? 'Record + Mic' : 'Record Take'}
          </button>
          <button onClick={stopTracking} disabled={status === 'idle'}>
            <Icon name="stop" size={13} /> Stop Camera
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button style={{ flex: '1 1 140px', minWidth: 0 }} onClick={() => fileInputRef.current?.click()} disabled={videoProgress !== null}>
            <Icon name="folder" size={13} /> Track Video File (.mp4/.webm)
          </button>
          <button onClick={() => mocapHub.tracker.calibrateNeutral()} title="Zero out slouching or camera angle">
            <Icon name="sliders" size={13} /> Calibrate
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleVideoImport(f);
              e.target.value = '';
            }}
          />
        </div>

        {videoProgress !== null && (
          <div style={{ fontSize: 12 }}>
            Tracking video with AI: {Math.round(videoProgress * 100)}%
            <div style={{ height: 6, background: '#1e293b', borderRadius: 4, overflow: 'hidden', marginTop: 4 }}>
              <div style={{ width: `${Math.round(videoProgress * 100)}%`, height: '100%', background: '#38bdf8' }} />
            </div>
          </div>
        )}

        <fieldset style={{ margin: 0 }}>
          <legend>AI Tracking Options</legend>
          <label className="field check"><input type="checkbox" checked={trackBody} onChange={(e) => setTrackBody(e.target.checked)} /><span>Full Body Tracking (33 3D joints)</span></label>
          <label className="field check"><input type="checkbox" checked={trackFace} onChange={(e) => setTrackFace(e.target.checked)} /><span>Face Tracking (478 pts + 52 expressions)</span></label>
          <label className="field check"><input type="checkbox" checked={trackHands} onChange={(e) => setTrackHands(e.target.checked)} /><span>Hand Tracking (21 joints × 2)</span></label>
          <label className="field check"><input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} /><span>Mirror webcam (natural self-view)</span></label>
          <label className="field check"><input type="checkbox" checked={upperBodyOnly} onChange={(e) => setUpperBodyOnly(e.target.checked)} /><span>Seated / Upper-body only</span></label>
          <label className="field check"><input type="checkbox" checked={depthTracking} onChange={(e) => setDepthTracking(e.target.checked)} /><span>Forward/back &amp; side-to-side lean tracking</span></label>
          <label className="field">
            <span>Head Tracking Sensitivity (far-range boost): {headSensitivity.toFixed(2)}×</span>
            <input type="range" min={0.5} max={3.0} step={0.1} value={headSensitivity} onChange={(e) => setHeadSensitivity(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>Arm Forward/Back Depth Boost: {armDepthGain.toFixed(2)}×</span>
            <input type="range" min={0.5} max={2.5} step={0.1} value={armDepthGain} onChange={(e) => setArmDepthGain(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>Anti-Jitter Stability (spike rejection): {Math.round(stability * 100)}%</span>
            <input type="range" min={0} max={1} step={0.05} value={stability} onChange={(e) => setStability(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>One-Euro Smoothing: {Math.round(smoothing * 100)}%</span>
            <input type="range" min={0} max={0.9} step={0.05} value={smoothing} onChange={(e) => setSmoothing(Number(e.target.value))} />
          </label>
        </fieldset>
      </div>

      {/* CENTER COLUMN: Live 3D Avatar Preview Stage + Clip Timeline & Send to Game */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontSize: 15 }}><Icon name="person" size={13} /> Live 3D Avatar</h3>
            <select
              data-testid="mocap-preview-avatar-select"
              aria-label="Preview Avatar Style"
              value={
                previewModelSource?.kind === 'project'
                  ? `model:${previewModelSource.path}`
                  : previewModelSource?.kind === 'builtin'
                    ? `builtin:${previewModelSource.key}`
                    : avatarPresetKey
              }
              onChange={(e) => {
                const k = e.target.value;
                if (k.startsWith('model:')) {
                  setPreviewModelSource({ kind: 'project', path: k.slice(6) });
                } else if (k.startsWith('builtin:')) {
                  setPreviewModelSource({ kind: 'builtin', key: k.slice(8) });
                } else {
                  setPreviewModelSource(null);
                  setAvatarPresetKey(k);
                  const p = AVATAR_PRESETS[k];
                  if (p) setPreviewAppearance(p.appearance);
                }
              }}
              style={{ fontSize: 12 }}
            >
              <optgroup label="High-End 3D Character Templates">
                {Object.entries(BUILTIN_GLB_AVATARS).map(([k, m]) => (
                  <option key={k} value={`builtin:${k}`}>{m.label}</option>
                ))}
              </optgroup>
              {models3d.filter((m) => /\.(glb|gltf|vrm)$/i.test(m)).length > 0 && (
                <optgroup label="Project 3D Characters (.glb)">
                  {models3d
                    .filter((m) => /\.(glb|gltf|vrm)$/i.test(m))
                    .map((m) => (
                      <option key={m} value={`model:${m}`}>
                        {m.split('/').pop()}
                      </option>
                    ))}
                </optgroup>
              )}
              <optgroup label="Built-in Stylized Avatars">
                {Object.entries(AVATAR_PRESETS).map(([k, p]) => (
                  <option key={k} value={k}>{p.label}</option>
                ))}
              </optgroup>
            </select>
            {previewModelInfo && (
              <span
                data-testid="mocap-model-rig-info"
                style={{ fontSize: 11, padding: '2px 7px', borderRadius: 8, background: 'rgba(56,189,248,0.16)', color: '#7dd3fc' }}
              >
                {previewModelInfo}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button data-testid="btn-put-myself-in-game" onClick={() => void captureSelfAvatar()} title="Scan your face & colors from the webcam onto your 3D avatar!">
              <Icon name="camera" size={13} /> Put Myself in Game
            </button>
            <button onClick={() => document.dispatchEvent(new CustomEvent('tw:open-model-hub'))} title="Import any .glb/.vrm model from online or AI 3D makers">
              <Icon name="globe" size={13} /> Online / AI Model…
            </button>
            <button data-testid="btn-send-live-to-game" onClick={sendLiveToGame}>
              <Icon name="sparkles" size={13} /> Drive {selection[0] ? 'Selected' : '3D Hero'} Live
            </button>
            <button onClick={() => store.set({ workspace: 'world', renderMode: '3d' })}>
              3D World →
            </button>
          </div>
        </div>

        <div
          ref={previewHostRef}
          style={{
            flex: 1,
            minHeight: 280,
            borderRadius: 10,
            overflow: 'hidden',
            border: '1px solid #334155',
            position: 'relative',
          }}
        />

        {/* Recorded Clip Editor & Timeline */}
        <div style={{ padding: 10, borderRadius: 8, background: 'var(--panel)', border: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13 }}>Recorded Clip Timeline</strong>
            <input
              type="text"
              value={clipName}
              onChange={(e) => setClipName(e.target.value)}
              placeholder="Clip name..."
              style={{ width: 170 }}
            />
            <button
              disabled={!activeClip}
              onClick={() => {
                if (clipPlaying) {
                  setClipPlaying(false);
                  stopPreviewAudio();
                } else if (activeClip) {
                  if (playerRef.current) playerRef.current.time = 0;
                  setClipTime(0);
                  setClipPlaying(true);
                  void playPreviewAudioForClip(activeClip, pendingAudioPreviewUrl);
                }
              }}
            >
              <Icon name={clipPlaying ? 'pause' : 'play'} size={13} /> {clipPlaying ? 'Pause' : 'Play Clip'}
            </button>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={clipLoop}
                onChange={(e) => {
                  setClipLoop(e.target.checked);
                  if (playerRef.current) playerRef.current.loop = e.target.checked;
                }}
              />
              Loop
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
              Speed
              <input
                type="number"
                min={0.2}
                max={3}
                step={0.1}
                value={clipSpeed}
                style={{ width: 54 }}
                onChange={(e) => {
                  const v = Math.max(0.1, Number(e.target.value) || 1);
                  setClipSpeed(v);
                  if (playerRef.current) playerRef.current.speed = v;
                }}
              />
            </label>
            <span style={{ flex: 1 }} />
            <button data-testid="btn-save-mocap-clip" disabled={!activeClip} onClick={() => void saveActiveClip()}>
              <Icon name="save" size={13} /> Save Clip
            </button>
            <button disabled={!activeClip} onClick={() => void sendClipToGame()}>
              <Icon name="play" size={13} /> Put Clip in Game
            </button>
          </div>

          {activeClip ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 12, minWidth: 70, fontVariantNumeric: 'tabular-nums' }}>
                  {clipTime.toFixed(2)}s / {activeClip.duration.toFixed(2)}s
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0.05, activeClip.duration)}
                  step={0.01}
                  value={clipTime}
                  onChange={(e) => {
                    setClipPlaying(false);
                    stopPreviewAudio();
                    scrub(Number(e.target.value));
                  }}
                  style={{ flex: 1 }}
                />
                <span style={{ fontSize: 11.5, opacity: 0.75 }}>{activeClip.frames.length} frames</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5, paddingTop: 4, borderTop: '1px solid var(--line)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  In
                  <input
                    data-testid="input-trim-start"
                    type="number"
                    min={0}
                    max={Math.max(0, activeClip.duration)}
                    step={0.05}
                    value={trimStartSec}
                    style={{ width: 60 }}
                    onChange={(e) => setTrimStartSec(Math.max(0, Number(e.target.value) || 0))}
                  />
                </label>
                <button data-testid="btn-trim-set-in" className="small" onClick={() => setTrimStartSec(Math.round(clipTime * 100) / 100)}>
                  Set In
                </button>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  Out
                  <input
                    data-testid="input-trim-end"
                    type="number"
                    min={0}
                    max={Math.max(0.05, activeClip.duration)}
                    step={0.05}
                    value={trimEndSec}
                    style={{ width: 60 }}
                    onChange={(e) => setTrimEndSec(Math.max(0, Number(e.target.value) || 0))}
                  />
                </label>
                <button data-testid="btn-trim-set-out" className="small" onClick={() => setTrimEndSec(Math.round(clipTime * 100) / 100)}>
                  Set Out
                </button>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }} title="Quaternion SLERP crossfade duration for seamless looping">
                  Fade
                  <input
                    data-testid="input-loop-crossfade"
                    type="number"
                    min={0}
                    max={2}
                    step={0.05}
                    value={loopCrossfadeSec}
                    style={{ width: 52 }}
                    onChange={(e) => setLoopCrossfadeSec(Math.max(0, Number(e.target.value) || 0))}
                  />
                  s
                </label>
                <button data-testid="btn-auto-cycle" className="small" onClick={autoFindCycle} title="Find the best repeating walk/run cycle automatically">
                  Auto-Find Cycle
                </button>
                <button data-testid="btn-apply-trim-loop" className="small primary" onClick={applyTrimAndLoop}>
                  Apply Trim{clipLoop ? ' & Seamless Loop' : ''}
                </button>
                {clipUndoStack.length > 0 && (
                  <button data-testid="btn-undo-trim" className="small" onClick={undoClipTrim}>
                    Undo Trim
                  </button>
                )}
                {(() => {
                  const seam = clipLoopSeam(activeClip);
                  const seamless = seam < 0.025;
                  return (
                    <span
                      data-testid="mocap-loop-seam"
                      style={{
                        padding: '1px 6px',
                        borderRadius: 6,
                        background: seamless ? 'rgba(34,197,94,0.18)' : 'rgba(250,204,21,0.18)',
                        color: seamless ? '#86efac' : '#fde047',
                      }}
                    >
                      Loop seam: {seam.toFixed(2)} rad{seamless ? ' (Seamless)' : ''}
                    </span>
                  );
                })()}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5 }}>
                <span style={{ padding: '1px 6px', borderRadius: 6, background: 'rgba(56,189,248,0.18)', color: '#7dd3fc' }}>
                  {activeClip.captureMode === 'body' ? 'Body' : activeClip.captureMode === 'face' ? 'Face + Voice' : 'Full Body+Face'}
                </span>
                <span style={{ opacity: 0.85 }}>
                  <Icon name="music" size={13} /> Audio: <strong>{pendingAudioBlob ? '(Recorded mic — unsaved)' : activeClip.audioAsset ? activeClip.audioAsset.split('/').pop() : 'None'}</strong>
                </span>
                <button className="small" onClick={() => void attachVoiceFileToActive()}>
                  <Icon name="music" size={13} /> Attach Voice / Monologue Audio…
                </button>
                {audioAssets.length > 0 && (
                  <select
                    aria-label="Pick project audio"
                    style={{ fontSize: 11 }}
                    value={activeClip.audioAsset ?? ''}
                    onChange={(e) => setActiveClip({ ...activeClip, audioAsset: e.target.value || undefined })}
                  >
                    <option value="">(No audio)</option>
                    {audioAssets.map((a) => (
                      <option key={a} value={a}>{a.split('/').pop()}</option>
                    ))}
                  </select>
                )}
              </div>
            </>
          ) : (
            <div style={{ fontSize: 12, opacity: 0.7 }}>
              Record a take with your webcam (or Demo Mode / Video File) to scrub, preview, save, and assign it to any 3D character!
            </div>
          )}
        </div>
      </div>

      {/* RIGHT COLUMN: Live AI Telemetry OR Body+Face+Voice Track Merger + Project Clips */}
      <div className="mocap-col mocap-right">
        <div className="specialist-tabs" style={{ display: 'flex', gap: 4 }}>
          <button className={rightTab === 'telemetry' ? 'selected small' : 'small'} onClick={() => setRightTab('telemetry')}>
            <Icon name="sliders" size={13} /> Live tracking
          </button>
          <button data-testid="btn-tab-merge" className={rightTab === 'merge' ? 'selected small' : 'small'} onClick={() => setRightTab('merge')}>
            <Icon name="workflow" size={13} /> Merge tracks
          </button>
        </div>

        {rightTab === 'merge' ? (
          <fieldset data-testid="mocap-merger-panel" style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
            <legend><Icon name="workflow" size={13} /> Merge Body + Face &amp; Voice</legend>
            <p className="hint" style={{ margin: 0 }}>
              Combine any <strong>Body-Only / 3D Animator clip</strong> with any close-up <strong>Face + Voice monologue clip</strong> into one performance — or layer them live on a character!
            </p>
            <label className="field">
              <span><Icon name="person" size={13} /> Body Track (mocap or 3D Anim)</span>
              <select value={mergeBodyClip} onChange={(e) => setMergeBodyClip(e.target.value)}>
                <option value="">(Pick Body clip…)</option>
                {mocapClips.map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span><Icon name="camera" size={13} /> Face + Voice Track</span>
              <select value={mergeFaceClip} onChange={(e) => setMergeFaceClip(e.target.value)}>
                <option value="">(Pick Face / Monologue clip…)</option>
                {mocapClips.map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span><Icon name="music" size={13} /> Audio Override (optional)</span>
              <select value={mergeAudioOverride} onChange={(e) => setMergeAudioOverride(e.target.value)}>
                <option value="">(Use Face clip's attached voice audio)</option>
                {audioAssets.map((a) => (
                  <option key={a} value={a}>{a.split('/').pop()}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Merged clip name</span>
              <input type="text" value={mergeName} onChange={(e) => setMergeName(e.target.value)} />
            </label>
            <label className="field">
              <span>Face start delay: {mergeFaceOffset.toFixed(2)}s</span>
              <input type="range" min={0} max={5} step={0.05} value={mergeFaceOffset} onChange={(e) => setMergeFaceOffset(Number(e.target.value))} />
            </label>
            <label className="field check"><input type="checkbox" checked={mergeLoopBody} onChange={(e) => setMergeLoopBody(e.target.checked)} /><span>Loop body clip to match monologue length</span></label>
            <label className="field check"><input type="checkbox" checked={mergeFaceHead} onChange={(e) => setMergeFaceHead(e.target.checked)} /><span>Face track drives head &amp; neck rotation</span></label>
            <button data-testid="btn-run-merge" className="primary" onClick={runMergeClips} disabled={!mergeBodyClip || !mergeFaceClip}>
              <Icon name="workflow" size={13} /> Merge &amp; Preview Together
            </button>
            <button
              disabled={!mergeBodyClip && !mergeFaceClip}
              onClick={() =>
                store.attachMocapToSelection({
                  source: 'clip',
                  clipName: mergeBodyClip || undefined,
                  faceClipName: mergeFaceClip || undefined,
                })
              }
              title="Keep Body and Face separate on the character so Event Sheets or the Speak wire can trigger the voice line anytime!"
            >
              <Icon name="sparkles" size={13} /> Assign Layered (Triggerable Voice)
            </button>
          </fieldset>
        ) : (
          <>
        <fieldset style={{ margin: 0 }}>
          <legend><Icon name="sparkles" size={13} /> Live AI Gesture Triggers</legend>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {MOCAP_GESTURES.map((g) => {
              const on = frame?.gestures[g] === true;
              return (
                <span
                  key={g}
                  style={{
                    fontSize: 11,
                    padding: '2px 7px',
                    borderRadius: 12,
                    border: `1px solid ${on ? '#22c55e' : '#334155'}`,
                    background: on ? 'rgba(34,197,94,0.22)' : 'rgba(15,23,42,0.6)',
                    color: on ? '#86efac' : '#94a3b8',
                    fontWeight: on ? 600 : 400,
                  }}
                >
                  {g}
                </span>
              );
            })}
          </div>
          <p className="hint" style={{ marginTop: 6 }}>
            Wire any gesture directly to doors, lights, dialogue, or spells using the "AI Gesture / Expression Trigger" behavior or Event Sheets!
          </p>
        </fieldset>

        <fieldset style={{ margin: 0 }}>
          <legend><Icon name="camera" size={13} /> Live Face Expressions (ARKit)</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
            {FEATURED_BLENDSHAPES.map((bs) => {
              const val = frame?.pose.blendshapes?.[bs] ?? 0;
              return (
                <div key={bs} style={{ display: 'grid', gridTemplateColumns: '115px 1fr 30px', alignItems: 'center', gap: 6, fontSize: 11 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.85 }}>{bs}</span>
                  <div style={{ height: 6, background: '#1e293b', borderRadius: 3, overflow: 'hidden' }}>
                    <div style={{ width: `${Math.round(val * 100)}%`, height: '100%', background: val > 0.45 ? '#38bdf8' : '#64748b' }} />
                  </div>
                  <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', opacity: 0.7 }}>{Math.round(val * 100)}</span>
                </div>
              );
            })}
          </div>
        </fieldset>
          </>
        )}

        <fieldset style={{ margin: 0, flex: 1 }}>
          <legend><Icon name="film" size={13} /> Project Mocap Clips ({mocapClips.length})</legend>
          {mocapClips.length === 0 ? (
            <p className="hint">No saved clips yet. Record a Body, Face+Voice, or Full take and click "Save Clip".</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {mocapClips.map((name) => {
                const c = mocapHub.getClip(name);
                const badge = c?.captureMode === 'body' ? 'person' : c?.captureMode === 'face' ? 'camera' : 'sparkles';
                return (
                  <div
                    key={name}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '5px 7px',
                      borderRadius: 6,
                      background: activeClip?.name === name ? 'rgba(56,189,248,0.16)' : 'rgba(30,41,59,0.5)',
                      border: '1px solid #334155',
                    }}
                  >
                    <button
                      style={{ flex: 1, textAlign: 'left', fontSize: 12, padding: '2px 4px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      onClick={() => c && loadClipForPreview(c)}
                    >
                      {<Icon name={badge} size={13} />} {name} {c?.audioAsset && <Icon name="music" size={13} />} {c ? `(${c.duration.toFixed(1)}s)` : ''}
                    </button>
                    <button
                      title={c?.captureMode === 'face' ? 'Assign as Face+Voice overlay on selected character' : 'Assign clip to character in scene'}
                      style={{ fontSize: 11, padding: '2px 6px' }}
                      onClick={() =>
                        c?.captureMode === 'face'
                          ? store.attachMocapToSelection({ source: 'clip', faceClipName: name })
                          : store.attachMocapToSelection({ source: 'clip', clipName: name })
                      }
                    >
                      Use
                    </button>
                    <button
                      title="Delete clip"
                      style={{ fontSize: 11, padding: '2px 5px' }}
                      onClick={() =>
                        void store
                          .deleteMocapClip(name)
                          .catch((e: unknown) => store.notify('error', `Could not delete clip: ${e instanceof Error ? e.message : String(e)}`))
                      }
                    >
                      <Icon name="close" size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </fieldset>
      </div>
    </div>
  );
}
