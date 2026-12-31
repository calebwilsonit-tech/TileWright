import {
  C,
  C3D,
  FEATURED_BLENDSHAPES,
  LEVEL_HEIGHT_3D,
  MOCAP_GESTURES,
  camera3dState,
  makeCollider3D,
  makeMesh3D,
  makeTransform3D,
  mocapHub,
  moveAndSlide3D,
  type Entity,
  type Light3D,
  type Mesh3D,
  type MocapGestureName,
  type Transform3D,
  type TransformIso,
  garmentFile,
  wearing,
  without,
} from '@tilewright/runtime';
import { defineBehavior, stateOf } from '../framework';
import { input, setOutput } from '../signals';
import {
  COMPARISONS,
  compare,
  describeRef,
  entityParam,
  num,
  registerAction,
  registerCondition,
  resolveRef,
  str,
} from '../events/sheet';
import { addEventEntry } from '../events/catalog';

const GESTURE_OPTIONS = MOCAP_GESTURES.map((g) => ({
  value: g,
  label: g.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
}));

const BLENDSHAPE_OPTIONS = FEATURED_BLENDSHAPES.map((b) => ({
  value: b,
  label: b.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
}));

function ensureTransform3D(e: Entity): Transform3D {
  let t3 = e.get<Transform3D>(C3D.Transform3D);
  if (!t3) {
    const tIso = e.get<TransformIso>(C.Transform);
    t3 = makeTransform3D({
      x: tIso?.x ?? 0,
      y: (tIso?.h ?? 0) * LEVEL_HEIGHT_3D,
      z: tIso?.y ?? 0,
    });
    e.set(C3D.Transform3D, t3);
  }
  return t3;
}

// ---------- 1. MocapAvatar Behavior (AI Face & Body Tracking -> 3D Character) ----------

export interface MocapAvatarSettings {
  /** 'live' reads webcam AI tracking; 'clip' plays a saved .mocap.json clip; 'demo' runs synthetic mocap. */
  source: 'live' | 'clip' | 'demo';
  /** Name of the recorded full or body .mocap.json clip (when source is 'clip'). */
  clipName: string;
  /** Optional separate Face + Voice / Monologue clip layered on top of the body clip or live body! */
  faceClipName?: string;
  /** Automatically play the clip's attached voice/monologue audio file when triggered. */
  playClipAudio?: boolean;
  trackBody: boolean;
  trackFace: boolean;
  trackHands: boolean;
  mirror: boolean;
  upperBodyOnly: boolean;
  rootMotion: boolean;
  smoothing: number;
  loop: boolean;
  playbackSpeed: number;
  autoStartCamera: boolean;
}

export const mocapAvatar = defineBehavior<MocapAvatarSettings>({
  id: 'mocapAvatar',
  name: 'AI Face & Body Mocap Avatar',
  category: '3D & Mocap',
  description: 'Drives this 3D character with live AI webcam tracking, a Body clip, a Face+Voice monologue clip, or both layered together.',
  phase: 'actuator',
  defaults: {
    source: 'live',
    clipName: '',
    faceClipName: '',
    playClipAudio: true,
    trackBody: true,
    trackFace: true,
    trackHands: false,
    mirror: true,
    upperBodyOnly: false,
    rootMotion: true,
    smoothing: 0.45,
    loop: true,
    playbackSpeed: 1,
    autoStartCamera: false,
  },
  fields: [
    {
      key: 'source',
      label: 'Motion source',
      type: 'select',
      options: [
        { value: 'live', label: 'Live Webcam AI Tracking' },
        { value: 'clip', label: 'Recorded / Animated Clip' },
        { value: 'demo', label: 'Built-in Demo Animation' },
      ],
    },
    { key: 'clipName', label: 'Body / Full clip name', type: 'text', showWhen: { key: 'source', is: ['clip'] }, help: 'Full mocap clip, Body-Only clip, or 3D Animator clip.' },
    { key: 'faceClipName', label: 'Face + Voice clip (optional layer)', type: 'text', help: 'Optional close-up Face/Monologue clip layered on top of the body (also triggered by the Speak wire!).' },
    { key: 'playClipAudio', label: 'Play attached voice/monologue audio', type: 'boolean' },
    { key: 'trackBody', label: 'Track body (33-joint 3D)', type: 'boolean' },
    { key: 'trackFace', label: 'Track face (52 expressions + head)', type: 'boolean' },
    { key: 'trackHands', label: 'Track hands', type: 'boolean' },
    { key: 'mirror', label: 'Mirror camera', type: 'boolean' },
    { key: 'upperBodyOnly', label: 'Upper body only (seated)', type: 'boolean' },
    { key: 'rootMotion', label: 'Allow crouch / jump / lean hips', type: 'boolean' },
    { key: 'smoothing', label: 'Motion smoothing', type: 'number', min: 0, max: 0.9, step: 0.05 },
    { key: 'loop', label: 'Loop body clip', type: 'boolean', showWhen: { key: 'source', is: ['clip'] } },
    { key: 'playbackSpeed', label: 'Playback speed', type: 'number', min: 0.1, max: 3, step: 0.1, showWhen: { key: 'source', is: ['clip'] } },
    { key: 'autoStartCamera', label: 'Auto-start webcam on Play', type: 'boolean', showWhen: { key: 'source', is: ['live'] } },
  ],
  inputs: [
    { name: 'play', label: 'Play clip', help: 'Starts playing the configured body/full mocap clip.' },
    { name: 'speak', label: 'Speak (Face + Voice)', help: 'Triggers a one-off Face + Voice monologue clip on top of the current body animation!' },
    { name: 'stop', label: 'Stop clip', help: 'Stops clip playback and voice audio.' },
  ],
  outputs: [
    { name: 'smiling', label: 'Smiling', help: 'Turns on while you smile on camera.' },
    { name: 'jawOpen', label: 'Mouth open', help: 'Turns on while your mouth is open.' },
    { name: 'handsUp', label: 'Hands up', help: 'Turns on while both hands are raised.' },
    { name: 'waving', label: 'Waving', help: 'Turns on while waving a hand.' },
    { name: 'crouching', label: 'Crouching', help: 'Turns on while crouching.' },
    { name: 'jumping', label: 'Jumping', help: 'Turns on while jumping.' },
    { name: 'speaking', label: 'Speaking', help: 'Turns on while a one-off Face + Voice monologue is playing.' },
  ],
  requires: {
    [C3D.Transform3D]: makeTransform3D(),
    [C3D.Mesh3D]: makeMesh3D({ shape: 'humanoid' }),
  },
  update(ctx, e, s) {
    const st = stateOf(e, 'mocapAvatar', () => ({
      started: false,
      prevPlay: false,
      prevSpeak: false,
      prevStop: false,
      clipStartedFor: '',
      pushedPose: false,
    }));

    // Handle wire inputs
    const pIn = input(e, 'play');
    if (pIn && !st.prevPlay && s.clipName) {
      mocapHub.playClipOnEntity(e.id, s.clipName, { loop: s.loop, speed: s.playbackSpeed, playAudio: s.playClipAudio !== false });
      st.clipStartedFor = s.clipName;
    }
    st.prevPlay = pIn;

    const spIn = input(e, 'speak');
    if (spIn && !st.prevSpeak && s.faceClipName) {
      mocapHub.playFaceVoiceOnEntity(e.id, s.faceClipName, { loop: false, speed: s.playbackSpeed, playAudio: s.playClipAudio !== false });
    }
    st.prevSpeak = spIn;

    const sIn = input(e, 'stop');
    if (sIn && !st.prevStop) {
      mocapHub.stopClipOnEntity(e.id);
      st.pushedPose = false;
    }
    st.prevStop = sIn;

    if (!st.started) {
      st.started = true;
      if (s.source === 'demo' && mocapHub.status === 'idle') {
        mocapHub.tracker.startDemoMode();
      } else if (s.source === 'live' && s.autoStartCamera && mocapHub.status === 'idle') {
        void mocapHub.tracker.setConfig({
          trackBody: s.trackBody,
          trackFace: s.trackFace,
          trackHands: s.trackHands,
          mirror: s.mirror,
          upperBodyOnly: s.upperBodyOnly,
          smoothing: s.smoothing,
        });
        void mocapHub.tracker.startWebcam().catch(() => {
          mocapHub.tracker.startDemoMode();
        });
      }
      if (s.source === 'clip' && s.faceClipName) {
        mocapHub.playFaceVoiceOnEntity(e.id, s.faceClipName, { loop: false, speed: s.playbackSpeed, playAudio: s.playClipAudio !== false });
      }
    }

    // 1. Auto-start configured Body/Full clip
    if (s.source === 'clip' && s.clipName && st.clipStartedFor !== s.clipName) {
      mocapHub.playClipOnEntity(e.id, s.clipName, {
        loop: s.loop,
        speed: s.playbackSpeed,
        playAudio: s.faceClipName ? false : s.playClipAudio !== false,
      });
      st.clipStartedFor = s.clipName;
    }

    const liveFrame = (s.source === 'live' || s.source === 'demo') && mocapHub.isTracking ? mocapHub.latestFrame : null;
    const layeredPose = mocapHub.stepEntityClip(e.id, ctx.dt, liveFrame?.pose ?? null);
    setOutput(e, 'speaking', mocapHub.isFaceVoicePlaying(e.id));

    if (layeredPose) {
      const hasBodyBones = Object.keys(layeredPose.bones).length > 0;
      const hasFaceMorphs = Object.keys(layeredPose.blendshapes ?? {}).length > 0;
      st.pushedPose = true;
      mocapHub.pushEntityPose(e.id, layeredPose, {
        body: s.trackBody && hasBodyBones,
        face: s.trackFace && hasFaceMorphs,
        rootMotion: s.rootMotion && hasBodyBones,
      });
      return;
    }

    // 2. Otherwise apply live / demo AI tracker frame!
    if (s.source === 'live' || s.source === 'demo') {
      void mocapHub.tracker
        .setConfig({
          trackBody: s.trackBody,
          trackFace: s.trackFace,
          trackHands: s.trackHands,
          mirror: s.mirror,
          upperBodyOnly: s.upperBodyOnly,
          smoothing: s.smoothing,
        })
        .catch(() => undefined);

      if (liveFrame) {
        const hasBodyBones = Object.keys(liveFrame.pose.bones).length > 0;
        const hasFaceMorphs = Object.keys(liveFrame.pose.blendshapes ?? {}).length > 0;
        st.pushedPose = true;
        mocapHub.pushEntityPose(e.id, liveFrame.pose, {
          body: s.trackBody && hasBodyBones,
          face: s.trackFace && hasFaceMorphs,
          rootMotion: s.rootMotion && hasBodyBones,
        });
        setOutput(e, 'smiling', liveFrame.gestures.smile);
        setOutput(e, 'jawOpen', liveFrame.gestures.jawOpen);
        setOutput(e, 'handsUp', liveFrame.gestures.handsUp);
        setOutput(e, 'waving', liveFrame.gestures.waveLeft || liveFrame.gestures.waveRight);
        setOutput(e, 'crouching', liveFrame.gestures.crouch);
        setOutput(e, 'jumping', liveFrame.gestures.jump);
        return;
      }
    }

    // 3. No active clip or live mocap frame: release mocap body ownership so baked clips resume cleanly.
    if (st.pushedPose) {
      st.pushedPose = false;
      mocapHub.clearEntityPose(e.id);
    }
  },
  summary(s) {
    if (s.source === 'clip') {
      return s.faceClipName
        ? `Plays Body "${s.clipName || '(none)'}" + Face/Voice "${s.faceClipName}"`
        : `Plays mocap clip "${s.clipName || '(none)'}"`;
    }
    if (s.source === 'demo') return 'Animated by built-in AI mocap demo';
    return `Live AI webcam tracking (${[s.trackBody && 'Body', s.trackFace && 'Face', s.trackHands && 'Hands'].filter(Boolean).join(' + ') || 'off'})`;
  },
});

// ---------- 2. MocapGestureTrigger Behavior ----------

export interface MocapGestureTriggerSettings {
  gesture: MocapGestureName;
  threshold: number;
  holdSeconds: number;
  message: string;
}

export const mocapGestureTrigger = defineBehavior<MocapGestureTriggerSettings>({
  id: 'mocapGestureTrigger',
  name: 'AI Gesture / Expression Trigger',
  category: '3D & Mocap',
  description: 'Sends a wire signal whenever the AI tracker sees a facial expression or body gesture (smile, wave, hands up, nod, crouch...).',
  phase: 'source',
  defaults: {
    gesture: 'smile',
    threshold: 0.45,
    holdSeconds: 0.1,
    message: '',
  },
  fields: [
    { key: 'gesture', label: 'Gesture or expression', type: 'select', options: GESTURE_OPTIONS },
    { key: 'threshold', label: 'Sensitivity (0.1 easy - 0.9 strict)', type: 'number', min: 0.1, max: 0.95, step: 0.05 },
    { key: 'holdSeconds', label: 'Hold time (seconds)', type: 'number', min: 0, max: 3, step: 0.05 },
    { key: 'message', label: 'Optional message when triggered', type: 'text' },
  ],
  inputs: [],
  outputs: [{ name: 'triggered', label: 'Triggered', help: 'On while the gesture or expression is held.' }],
  requires: {},
  update(ctx, e, s) {
    const st = stateOf(e, 'mocapGestureTrigger', () => ({ held: 0, active: false }));
    const score = mocapHub.getGestureScore(s.gesture);
    const activeNow = score >= s.threshold || mocapHub.isGestureActive(s.gesture);
    if (activeNow) {
      st.held += ctx.dt;
    } else {
      st.held = 0;
    }
    const fired = st.held >= s.holdSeconds;
    if (fired && !st.active) {
      ctx.events.emit('mocap-gesture', { entity: e.id, gesture: s.gesture, score });
      if (s.message) ctx.events.emit('message', { text: s.message });
    }
    st.active = fired;
    setOutput(e, 'triggered', fired);
  },
  summary(s) {
    return `Fires when you do "${s.gesture}"`;
  },
});

// ---------- 3. 3D Character Controller Behavior ----------

export interface Controller3DSettings {
  speed: number;
  runSpeed: number;
  jumpSpeed: number;
  gravity: number;
  turnSpeed: number;
  floorY: number;
  /** Move WASD relative to the active 3D camera yaw (FPS / TPS mouse-look). */
  cameraRelative: boolean;
  /** Maximum stair/ramp step height in meters (default 0.45). */
  stepHeight: number;
  /** Also let body lean / jump from AI mocap control movement! */
  mocapJump: boolean;
}

export const controller3d = defineBehavior<Controller3DSettings>({
  id: 'controller3d',
  name: '3D Character Controller',
  category: '3D & Mocap',
  description: 'Godot-style 3D movement with real wall/collider sliding, camera-relative WASD/FPS mouse-look, Shift run, Space jump, and optional AI mocap jump.',
  phase: 'control',
  defaults: {
    speed: 4.8,
    runSpeed: 8.0,
    jumpSpeed: 6.2,
    gravity: 16.5,
    turnSpeed: 10,
    floorY: 0,
    cameraRelative: true,
    stepHeight: 0.45,
    mocapJump: true,
  },
  fields: [
    { key: 'speed', label: 'Walk speed', type: 'number', min: 0.5, max: 30, step: 0.5 },
    { key: 'runSpeed', label: 'Run speed', type: 'number', min: 1, max: 40, step: 0.5 },
    { key: 'jumpSpeed', label: 'Jump velocity', type: 'number', min: 0, max: 25, step: 0.5 },
    { key: 'gravity', label: 'Gravity', type: 'number', min: 0, max: 50, step: 0.5 },
    { key: 'turnSpeed', label: 'Turn smoothing', type: 'number', min: 1, max: 30, step: 1 },
    { key: 'floorY', label: 'Base floor height Y', type: 'number', min: -20, max: 50, step: 0.5 },
    { key: 'cameraRelative', label: 'Camera-relative WASD (FPS / TPS)', type: 'boolean' },
    { key: 'stepHeight', label: 'Step-up height (m)', type: 'number', min: 0, max: 1.5, step: 0.05 },
    { key: 'mocapJump', label: 'Jump when I jump on camera', type: 'boolean' },
  ],
  inputs: [],
  outputs: [
    { name: 'moving', label: 'Moving' },
    { name: 'grounded', label: 'On ground' },
    { name: 'hitWall', label: 'Touching wall' },
  ],
  requires: {
    [C3D.Transform3D]: makeTransform3D(),
  },
  update(ctx, e, s) {
    const t3 = ensureTransform3D(e);
    if (!e.has(C3D.Collider3D)) {
      e.set(C3D.Collider3D, makeCollider3D({ shape: 'capsule', radius: 0.36, height: 1.75, offsetY: 0.875 }));
    }
    const st = stateOf(e, 'controller3d', () => ({ vy: 0, grounded: true, prevMocapJump: false }));

    const ix = (ctx.input.down('move_right') ? 1 : 0) - (ctx.input.down('move_left') ? 1 : 0);
    const iz = (ctx.input.down('move_down') ? 1 : 0) - (ctx.input.down('move_up') ? 1 : 0);
    const len = Math.hypot(ix, iz);
    const moveSpeed = ctx.input.down('run') ? s.runSpeed : s.speed;

    let dx = 0;
    let dz = 0;
    if (len > 0.01) {
      const lx = ix / len;
      const lz = iz / len;
      if (s.cameraRelative) {
        // Project camera forward/right onto XZ plane
        let fx = camera3dState.forward.x;
        let fz = camera3dState.forward.z;
        const fl = Math.hypot(fx, fz);
        if (fl > 1e-4) {
          fx /= fl;
          fz /= fl;
        } else {
          fx = 0;
          fz = -1;
        }
        const rx = -fz;
        const rz = fx;
        const mx = rx * lx - fx * lz;
        const mz = rz * lx - fz * lz;
        dx = mx * moveSpeed * ctx.dt;
        dz = mz * moveSpeed * ctx.dt;
        const targetYaw = (Math.atan2(mx, mz) * 180) / Math.PI;
        const diff = ((targetYaw - t3.ry + 540) % 360) - 180;
        t3.ry += diff * Math.min(1, s.turnSpeed * ctx.dt);
      } else {
        dx = lx * moveSpeed * ctx.dt;
        dz = lz * moveSpeed * ctx.dt;
        const targetYaw = (Math.atan2(lx, lz) * 180) / Math.PI;
        const diff = ((targetYaw - t3.ry + 540) % 360) - 180;
        t3.ry += diff * Math.min(1, s.turnSpeed * ctx.dt);
      }
    }

    const mocapJumpNow = s.mocapJump && mocapHub.isGestureActive('jump');
    const wantJump = ctx.input.pressed('jump') || (mocapJumpNow && !st.prevMocapJump);
    st.prevMocapJump = mocapJumpNow;

    if (wantJump && st.grounded && s.jumpSpeed > 0) {
      st.vy = s.jumpSpeed;
      st.grounded = false;
    }

    st.vy -= s.gravity * ctx.dt;
    const dy = st.vy * ctx.dt;

    const slide = moveAndSlide3D(
      { world: ctx.world, map: ctx.map, terrain: ctx.runtime.terrain3d, events: ctx.events, compat: ctx.compat },
      e,
      dx,
      dy,
      dz,
      { floorY: s.floorY, stepHeight: s.stepHeight ?? 0.45 },
    );

    if (slide.grounded) {
      st.vy = Math.max(0, st.vy);
      st.grounded = true;
    } else {
      st.grounded = false;
    }
    if (slide.hitCeiling && st.vy > 0) st.vy = 0;

    setOutput(e, 'moving', len > 0.01);
    setOutput(e, 'grounded', st.grounded);
    setOutput(e, 'hitWall', slide.hitWall);
  },
});

// ---------- 4. 3D Rotator, Bobber & LookAt Behaviors ----------

export interface Rotator3DSettings {
  speedX: number;
  speedY: number;
  speedZ: number;
  requireSignal: boolean;
}

export const rotator3d = defineBehavior<Rotator3DSettings>({
  id: 'rotator3d',
  timing: 'realtime',
  name: '3D Spinner',
  category: '3D & Mocap',
  description: 'Smoothly spins a 3D object around X, Y, and Z axes (optionally only while its Active wire is on).',
  phase: 'actuator',
  defaults: { speedX: 0, speedY: 60, speedZ: 0, requireSignal: false },
  fields: [
    { key: 'speedX', label: 'Spin X (deg/sec)', type: 'number', min: -720, max: 720, step: 5 },
    { key: 'speedY', label: 'Spin Y (deg/sec)', type: 'number', min: -720, max: 720, step: 5 },
    { key: 'speedZ', label: 'Spin Z (deg/sec)', type: 'number', min: -720, max: 720, step: 5 },
    { key: 'requireSignal', label: 'Only spin when wired signal is on', type: 'boolean' },
  ],
  inputs: [{ name: 'active', label: 'Active' }],
  outputs: [],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(ctx, e, s) {
    if (s.requireSignal && !input(e, 'active')) return;
    const t3 = ensureTransform3D(e);
    t3.rx = (t3.rx + s.speedX * ctx.dt) % 360;
    t3.ry = (t3.ry + s.speedY * ctx.dt) % 360;
    t3.rz = (t3.rz + s.speedZ * ctx.dt) % 360;
  },
});

export interface Bob3DSettings {
  amplitudeY: number;
  speed: number;
  liftOnSignal: number;
  latch?: boolean;
}

export const bob3d = defineBehavior<Bob3DSettings>({
  id: 'bob3d',
  timing: 'realtime',
  name: '3D Hover & Lift',
  category: '3D & Mocap',
  description: 'Makes a 3D object gently hover, and smoothly lifts it upward when its Lift wire turns on (great for magic gates or floating crystals!).',
  phase: 'actuator',
  defaults: { amplitudeY: 0.2, speed: 2.2, liftOnSignal: 2.4, latch: false },
  fields: [
    { key: 'amplitudeY', label: 'Hover height', type: 'number', min: 0, max: 5, step: 0.05 },
    { key: 'speed', label: 'Hover speed', type: 'number', min: 0, max: 15, step: 0.2 },
    { key: 'liftOnSignal', label: 'Extra lift when wired', type: 'number', min: -10, max: 20, step: 0.2 },
    { key: 'latch', label: 'Stay lifted once triggered', type: 'boolean' },
  ],
  inputs: [{ name: 'lift', label: 'Lift' }],
  outputs: [],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(ctx, e, s) {
    const t3 = ensureTransform3D(e);
    const st = stateOf(e, 'bob3d', () => ({ baseY: t3.y, liftCur: 0, t: 0, latched: false }));
    st.t += ctx.dt;
    const on = input(e, 'lift');
    if (on && s.latch) st.latched = true;
    const targetLift = on || (s.latch && st.latched) ? s.liftOnSignal : 0;
    st.liftCur += (targetLift - st.liftCur) * Math.min(1, ctx.dt * 5);
    t3.y = st.baseY + st.liftCur + Math.sin(st.t * s.speed) * s.amplitudeY;
  },
});

export interface LookAt3DSettings {
  targetTag: string;
  smoothing: number;
}

export const lookAt3d = defineBehavior<LookAt3DSettings>({
  id: 'lookAt3d',
  timing: 'realtime',
  name: '3D Look At',
  category: '3D & Mocap',
  description: 'Smoothly turns this 3D object to face the nearest object with a tag (such as "player").',
  phase: 'actuator',
  defaults: { targetTag: 'player', smoothing: 6 },
  fields: [
    { key: 'targetTag', label: 'Target tag', type: 'text' },
    { key: 'smoothing', label: 'Turn speed', type: 'number', min: 0.5, max: 30, step: 0.5 },
  ],
  inputs: [],
  outputs: [],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(ctx, e, s) {
    const target = ctx.world.withTag(s.targetTag)[0];
    if (!target || target.id === e.id) return;
    const t3 = ensureTransform3D(e);
    const target3 = target.get<Transform3D>(C3D.Transform3D);
    const targetIso = target.get<TransformIso>(C.Transform);
    const tx = target3?.x ?? targetIso?.x ?? 0;
    const tz = target3?.z ?? targetIso?.y ?? 0;
    const targetYaw = (Math.atan2(tx - t3.x, tz - t3.z) * 180) / Math.PI;
    const diff = ((targetYaw - t3.ry + 540) % 360) - 180;
    t3.ry += diff * Math.min(1, s.smoothing * ctx.dt);
  },
});

// ---------- 5. Event Sheet & Logic Graph Conditions + Actions ----------

addEventEntry({
  id: 'mocap-gesture',
  label: 'an AI face or body gesture is detected',
  entityLabel: 'detects an AI gesture',
});

registerCondition({
  id: 'mocapGesture',
  label: 'AI Mocap detects gesture',
  category: '3D & Mocap',
  params: [{ key: 'gesture', label: 'Gesture / Expression', type: 'select', default: 'smile', options: GESTURE_OPTIONS }],
  describe: (p) => `AI mocap detects "${str(p, 'gesture')}"`,
  test: (_ctx, p) => mocapHub.isGestureActive(str(p, 'gesture') as MocapGestureName),
});

registerCondition({
  id: 'mocapBlendshape',
  label: 'AI Face expression value',
  category: '3D & Mocap',
  params: [
    { key: 'name', label: 'Expression', type: 'select', default: 'jawOpen', options: BLENDSHAPE_OPTIONS },
    { key: 'op', label: 'Comparison', type: 'select', default: '>', options: COMPARISONS },
    { key: 'value', label: 'Threshold (0..1)', type: 'number', default: 0.45, min: 0, max: 1, step: 0.05 },
  ],
  describe: (p) => `face "${str(p, 'name')}" ${str(p, 'op')} ${num(p, 'value')}`,
  test: (_ctx, p) => compare(mocapHub.getBlendshape(str(p, 'name')), str(p, 'op'), num(p, 'value')),
});

registerCondition({
  id: 'mocapTrackingActive',
  label: 'AI Mocap tracking is active',
  category: '3D & Mocap',
  params: [],
  describe: () => 'AI mocap tracking is active',
  test: () => mocapHub.isTracking,
});

registerAction({
  id: 'mocapPlayClip',
  label: 'Play AI Mocap clip on 3D character',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Character'),
    { key: 'clip', label: 'Clip name', type: 'text', default: '' },
    { key: 'loop', label: 'Loop', type: 'boolean', default: true },
    { key: 'speed', label: 'Speed', type: 'number', default: 1, min: 0.1, max: 3, step: 0.1 },
  ],
  describe: (p, n) => `play mocap clip "${str(p, 'clip')}" on ${describeRef(str(p, 'target'), n)}`,
  run: (ctx, p, row) => {
    const clip = str(p, 'clip');
    if (!clip) return;
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      mocapHub.playClipOnEntity(e.id, clip, { loop: Boolean(p.loop ?? true), speed: num(p, 'speed', 1) });
    }
  },
});

registerAction({
  id: 'mocapPlayFaceVoice',
  label: 'Play 3D Face + Voice line / monologue (keeps body moving)',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Character'),
    { key: 'clip', label: 'Face + Voice clip name', type: 'text', default: '' },
    { key: 'loop', label: 'Loop', type: 'boolean', default: false },
    { key: 'speed', label: 'Speed', type: 'number', default: 1, min: 0.2, max: 3, step: 0.1 },
  ],
  describe: (p, n) => `speak Face+Voice clip "${str(p, 'clip')}" on ${describeRef(str(p, 'target'), n)}`,
  run: (ctx, p, row) => {
    const clip = str(p, 'clip');
    if (!clip) return;
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      mocapHub.playFaceVoiceOnEntity(e.id, clip, { loop: Boolean(p.loop ?? false), speed: num(p, 'speed', 1), playAudio: true });
    }
  },
});

registerAction({
  id: 'mocapPlayLayered',
  label: 'Play separate Body + Face clips together',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Character'),
    { key: 'bodyClip', label: 'Body clip name', type: 'text', default: '' },
    { key: 'faceClip', label: 'Face / Voice clip name', type: 'text', default: '' },
    { key: 'bodyLoop', label: 'Loop body', type: 'boolean', default: true },
    { key: 'faceLoop', label: 'Loop face', type: 'boolean', default: false },
  ],
  describe: (p, n) => `play body "${str(p, 'bodyClip')}" + face "${str(p, 'faceClip')}" on ${describeRef(str(p, 'target'), n)}`,
  run: (ctx, p, row) => {
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      mocapHub.playLayeredOnEntity(e.id, {
        bodyClip: str(p, 'bodyClip') || undefined,
        faceClip: str(p, 'faceClip') || undefined,
        bodyLoop: Boolean(p.bodyLoop ?? true),
        faceLoop: Boolean(p.faceLoop ?? false),
        playAudio: true,
      });
    }
  },
});

registerAction({
  id: 'mocapStopClip',
  label: 'Stop AI Mocap clip',
  category: '3D & Mocap',
  params: [entityParam('target', 'Character')],
  describe: (p, n) => `stop mocap clip on ${describeRef(str(p, 'target'), n)}`,
  run: (ctx, p, row) => {
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      mocapHub.stopClipOnEntity(e.id);
    }
  },
});

registerAction({
  id: 'mocapStartWebcam',
  label: 'Start AI Webcam Face & Body Tracking',
  category: '3D & Mocap',
  params: [{ key: 'demoFallback', label: 'Use demo if no camera', type: 'boolean', default: true }],
  describe: () => 'start AI webcam tracking',
  run: (_ctx, p) => {
    if (mocapHub.isTracking) return;
    void mocapHub.tracker.startWebcam().catch(() => {
      if (p.demoFallback !== false) mocapHub.tracker.startDemoMode();
    });
  },
});

registerAction({
  id: 'mocapStopWebcam',
  label: 'Stop AI Webcam Tracking',
  category: '3D & Mocap',
  params: [],
  describe: () => 'stop AI webcam tracking',
  run: () => mocapHub.tracker.stop(),
});

registerAction({
  id: 'setRotation3d',
  label: 'Set 3D rotation',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Object'),
    { key: 'rx', label: 'Rot X (deg)', type: 'number', default: 0 },
    { key: 'ry', label: 'Rot Y (deg)', type: 'number', default: 0 },
    { key: 'rz', label: 'Rot Z (deg)', type: 'number', default: 0 },
  ],
  describe: (p, n) => `rotate ${describeRef(str(p, 'target'), n)} to (${num(p, 'rx')}, ${num(p, 'ry')}, ${num(p, 'rz')})°`,
  run: (ctx, p, row) => {
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const t3 = ensureTransform3D(e);
      t3.rx = num(p, 'rx');
      t3.ry = num(p, 'ry');
      t3.rz = num(p, 'rz');
    }
  },
});

registerAction({
  id: 'setScale3d',
  label: 'Set 3D scale',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Object'),
    { key: 'sx', label: 'Scale X', type: 'number', default: 1, min: 0.01, max: 50, step: 0.1 },
    { key: 'sy', label: 'Scale Y', type: 'number', default: 1, min: 0.01, max: 50, step: 0.1 },
    { key: 'sz', label: 'Scale Z', type: 'number', default: 1, min: 0.01, max: 50, step: 0.1 },
  ],
  describe: (p, n) => `scale ${describeRef(str(p, 'target'), n)} to (${num(p, 'sx', 1)}, ${num(p, 'sy', 1)}, ${num(p, 'sz', 1)})`,
  run: (ctx, p, row) => {
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const t3 = ensureTransform3D(e);
      t3.sx = num(p, 'sx', 1);
      t3.sy = num(p, 'sy', 1);
      t3.sz = num(p, 'sz', 1);
    }
  },
});

registerAction({
  id: 'setColor3d',
  label: 'Set 3D material colour',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Object'),
    { key: 'color', label: 'Hex colour (e.g. #38bdf8)', type: 'text', default: '#38bdf8' },
  ],
  describe: (p, n) => `tint ${describeRef(str(p, 'target'), n)} to ${str(p, 'color')}`,
  run: (ctx, p, row) => {
    const hex = parseInt(str(p, 'color').replace(/^#/, ''), 16);
    if (Number.isNaN(hex)) return;
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const m = e.get<Mesh3D>(C3D.Mesh3D);
      if (m) m.material.color = hex;
    }
  },
});

registerAction({
  id: 'wearGarment3d',
  label: 'Put clothes on a 3D character',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Object'),
    { key: 'garment', label: 'Garment (e.g. jacket)', type: 'text', default: '' },
  ],
  describe: (p, n) => `${describeRef(str(p, 'target'), n)} puts on ${str(p, 'garment') || '…'}`,
  run: (ctx, p, row) => {
    const garment = str(p, 'garment').trim();
    if (!garment) return;
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const m = e.get<Mesh3D>(C3D.Mesh3D);
      if (m) m.outfit = wearing(m.outfit, garmentFile(garment));
    }
  },
});

registerAction({
  id: 'takeOffGarment3d',
  label: 'Take clothes off a 3D character',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Object'),
    { key: 'garment', label: 'Garment or slot (top, legs, outer, feet; empty: all)', type: 'text', default: 'outer' },
  ],
  describe: (p, n) => `${describeRef(str(p, 'target'), n)} takes off ${str(p, 'garment') || 'all clothes'}`,
  run: (ctx, p, row) => {
    const what = str(p, 'garment').trim();
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const m = e.get<Mesh3D>(C3D.Mesh3D);
      if (m) m.outfit = what ? without(m.outfit, what) : [];
    }
  },
});

registerAction({
  id: 'setLight3d',
  label: 'Set 3D light intensity',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Light'),
    { key: 'intensity', label: 'Intensity', type: 'number', default: 3, min: 0, max: 20, step: 0.5 },
    { key: 'enabled', label: 'Enabled', type: 'boolean', default: true },
  ],
  describe: (p, n) => `set light ${describeRef(str(p, 'target'), n)} intensity to ${num(p, 'intensity', 3)}`,
  run: (ctx, p, row) => {
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const l = e.get<Light3D>(C3D.Light3D);
      if (l) {
        l.intensity = num(p, 'intensity', 3);
        l.enabled = Boolean(p.enabled ?? true);
      }
    }
  },
});

registerAction({
  id: 'setMeshQuality3d',
  label: 'Set 3D face count / mesh quality',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Object'),
    { key: 'quality', label: 'Face quality (0.1 low - 1.0 full)', type: 'number', default: 0.5, min: 0.1, max: 1, step: 0.05 },
  ],
  describe: (p, n) => `set 3D face quality of ${describeRef(str(p, 'target'), n)} to ${Math.round(num(p, 'quality', 0.5) * 100)}%`,
  run: (ctx, p, row) => {
    const q = Math.max(0.1, Math.min(1, num(p, 'quality', 0.5)));
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const m = e.get<Mesh3D>(C3D.Mesh3D);
      if (m) m.meshQuality = q;
    }
  },
});
