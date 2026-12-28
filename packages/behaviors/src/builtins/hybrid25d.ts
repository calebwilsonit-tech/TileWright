import {
  C,
  C3D,
  LEVEL_HEIGHT_3D,
  camera3dState,
  makeCollider3D,
  makeTransform3D,
  mocapHub,
  moveAndSlide3D,
  type Camera3D,
  type Camera3DFollowMode,
  type Entity,
  type Sprite3D,
  type Transform3D,
  type TransformIso,
} from '@tilewright/runtime';
import { defineBehavior, stateOf } from '../framework';
import { setOutput } from '../signals';
import { describeRef, entityParam, num, registerAction, resolveRef, str } from '../events/sheet';

function ensureT3(e: Entity): Transform3D {
  let t3 = e.get<Transform3D>(C3D.Transform3D);
  if (!t3) {
    const tIso = e.get<TransformIso>(C.Transform);
    t3 = makeTransform3D({ x: tIso?.x ?? 0, y: (tIso?.h ?? 0) * LEVEL_HEIGHT_3D, z: tIso?.y ?? 0 });
    e.set(C3D.Transform3D, t3);
  }
  return t3;
}

// ---------- 1. 2.5D Side-Scroller Platformer Controller ----------

export interface Platformer25DSettings {
  speed: number;
  runSpeed: number;
  jumpSpeed: number;
  gravity: number;
  maxJumps: number;
  coyoteTime: number;
  jumpBuffer: number;
  /** Lock Z depth to stay on a 2D plane, or allow W/S depth lane movement (beat-em-up / 2.5D lanes). */
  allowDepthMove: boolean;
  depthSpeed: number;
  floorY: number;
  /** Flip Sprite3D automatically when moving left vs right. */
  autoFlipSprite: boolean;
  /** Also turn 3D mesh yaw left (-90°) / right (+90°) when moving. */
  turnMesh3D: boolean;
  idleClip: string;
  runClip: string;
  jumpClip: string;
  fallClip: string;
  mocapJump: boolean;
}

export const platformer25d = defineBehavior<Platformer25DSettings>({
  id: 'platformer25d',
  name: '2.5D Side-Scroller Controller',
  category: '3D & Mocap',
  description: 'Responsive 2.5D side-scroller movement (A/D move, Space jump with coyote time, jump buffering, variable jump height, double-jump, 3D collisions, and automatic Sprite3D flipping/clips).',
  phase: 'control',
  defaults: {
    speed: 6.2,
    runSpeed: 9.2,
    jumpSpeed: 9.4,
    gravity: 24,
    maxJumps: 2,
    coyoteTime: 0.12,
    jumpBuffer: 0.12,
    allowDepthMove: false,
    depthSpeed: 4.0,
    floorY: 0,
    autoFlipSprite: true,
    turnMesh3D: false,
    idleClip: 'idle',
    runClip: 'walk',
    jumpClip: 'jump',
    fallClip: 'fall',
    mocapJump: true,
  },
  fields: [
    { key: 'speed', label: 'Move speed', type: 'number', min: 1, max: 30, step: 0.5 },
    { key: 'runSpeed', label: 'Sprint speed (Shift)', type: 'number', min: 1, max: 40, step: 0.5 },
    { key: 'jumpSpeed', label: 'Jump impulse', type: 'number', min: 1, max: 30, step: 0.5 },
    { key: 'gravity', label: 'Gravity', type: 'number', min: 2, max: 60, step: 1 },
    { key: 'maxJumps', label: 'Max jumps (2 = double jump)', type: 'number', min: 1, max: 5, step: 1 },
    { key: 'coyoteTime', label: 'Coyote time (s)', type: 'number', min: 0, max: 0.4, step: 0.02 },
    { key: 'jumpBuffer', label: 'Jump buffer (s)', type: 'number', min: 0, max: 0.4, step: 0.02 },
    { key: 'allowDepthMove', label: 'Allow W/S depth lanes (2.5D belt-scroller)', type: 'boolean' },
    { key: 'floorY', label: 'Base floor Y', type: 'number', min: -50, max: 50, step: 0.5 },
    { key: 'autoFlipSprite', label: 'Auto-flip Sprite3D left/right', type: 'boolean' },
    { key: 'turnMesh3D', label: 'Rotate 3D mesh left/right', type: 'boolean' },
    { key: 'idleClip', label: 'Idle sprite clip', type: 'text' },
    { key: 'runClip', label: 'Run sprite clip', type: 'text' },
    { key: 'jumpClip', label: 'Jump sprite clip', type: 'text' },
    { key: 'fallClip', label: 'Fall sprite clip', type: 'text' },
    { key: 'mocapJump', label: 'Jump when I jump on camera', type: 'boolean' },
  ],
  inputs: [],
  outputs: [
    { name: 'moving', label: 'Moving' },
    { name: 'grounded', label: 'On ground' },
    { name: 'jumping', label: 'In air' },
  ],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(ctx, e, s) {
    const t3 = ensureT3(e);
    if (!e.has(C3D.Collider3D)) {
      e.set(C3D.Collider3D, makeCollider3D({ shape: 'box', w: 0.72, h: 1.45, d: 0.72, offsetY: 0.725 }));
    }
    const st = stateOf(e, 'platformer25d', () => ({
      vy: 0,
      grounded: true,
      coyote: 0,
      buffer: 0,
      jumpsUsed: 0,
      facingRight: true,
      prevMocapJump: false,
    }));

    const ix = (ctx.input.down('move_right') ? 1 : 0) - (ctx.input.down('move_left') ? 1 : 0);
    const iz = s.allowDepthMove ? (ctx.input.down('move_down') ? 1 : 0) - (ctx.input.down('move_up') ? 1 : 0) : 0;
    const speed = ctx.input.down('run') ? s.runSpeed : s.speed;

    const dx = ix * speed * ctx.dt;
    const dz = iz * (s.depthSpeed || 4) * ctx.dt;

    if (ix > 0) st.facingRight = true;
    else if (ix < 0) st.facingRight = false;

    const mocapJumpNow = s.mocapJump && mocapHub.isGestureActive('jump');
    const jumpPressed = ctx.input.pressed('jump') || ctx.input.pressed('move_up') && !s.allowDepthMove || (mocapJumpNow && !st.prevMocapJump);
    st.prevMocapJump = mocapJumpNow;

    if (jumpPressed) st.buffer = Math.max(0, s.jumpBuffer);
    else st.buffer = Math.max(0, st.buffer - ctx.dt);

    if (st.grounded) {
      st.coyote = Math.max(0, s.coyoteTime);
      st.jumpsUsed = 0;
    } else {
      st.coyote = Math.max(0, st.coyote - ctx.dt);
    }

    const canFirstJump = st.coyote > 0;
    const canAirJump = st.jumpsUsed < Math.max(1, Math.round(s.maxJumps || 1));
    if (st.buffer > 0 && (canFirstJump || canAirJump)) {
      st.vy = s.jumpSpeed;
      st.grounded = false;
      st.coyote = 0;
      st.buffer = 0;
      st.jumpsUsed = canFirstJump ? 1 : st.jumpsUsed + 1;
    }

    // Variable jump height: releasing jump early trims upward velocity for crisp short hops!
    if (st.vy > 0 && !ctx.input.down('jump') && !(ctx.input.down('move_up') && !s.allowDepthMove)) {
      st.vy *= Math.max(0.5, 1 - 6.5 * ctx.dt);
    }

    st.vy -= s.gravity * ctx.dt;
    const dy = st.vy * ctx.dt;

    const slide = moveAndSlide3D(
      { world: ctx.world, map: ctx.map, terrain: ctx.runtime.terrain3d, events: ctx.events, compat: ctx.compat },
      e,
      dx,
      dy,
      dz,
      { floorY: s.floorY, stepHeight: 0.25 },
    );

    if (slide.grounded) {
      st.vy = Math.max(0, st.vy);
      st.grounded = true;
    } else {
      st.grounded = false;
    }
    if (slide.hitCeiling && st.vy > 0) st.vy = 0;

    // Auto-flip Sprite3D & choose clip
    const sp = e.get<Sprite3D>(C3D.Sprite3D);
    if (sp) {
      if (s.autoFlipSprite) sp.flipX = !st.facingRight;
      const wantClip = !st.grounded
        ? st.vy >= 0
          ? s.jumpClip
          : s.fallClip || s.jumpClip
        : Math.abs(ix) > 0.01
          ? s.runClip
          : s.idleClip;
      if (wantClip) sp.clip = wantClip;
    }
    if (s.turnMesh3D) {
      const targetYaw = st.facingRight ? 90 : -90;
      const diff = ((targetYaw - t3.ry + 540) % 360) - 180;
      t3.ry += diff * Math.min(1, 14 * ctx.dt);
    }

    setOutput(e, 'moving', Math.abs(ix) > 0.01 || Math.abs(iz) > 0.01);
    setOutput(e, 'grounded', st.grounded);
    setOutput(e, 'jumping', !st.grounded);
  },
});

// ---------- 2. Non-Isometric Top-Down / HD-2D 2.5D Controller ----------

export interface TopDown25DSettings {
  speed: number;
  runSpeed: number;
  jumpSpeed: number;
  gravity: number;
  floorY: number;
  autoFlipSprite: boolean;
  idleClip: string;
  walkClip: string;
  runClip: string;
}

export const topDown25d = defineBehavior<TopDown25DSettings>({
  id: 'topDown25d',
  name: 'Top-Down / HD-2D Controller',
  category: '3D & Mocap',
  description: 'Crisp non-isometric 8-directional top-down / HD-2D movement with 3D wall/collider sliding, optional jump, and automatic Sprite3D directional facing + clips.',
  phase: 'control',
  defaults: {
    speed: 5.2,
    runSpeed: 8.2,
    jumpSpeed: 6.5,
    gravity: 20,
    floorY: 0,
    autoFlipSprite: true,
    idleClip: 'idle',
    walkClip: 'walk',
    runClip: 'run',
  },
  fields: [
    { key: 'speed', label: 'Walk speed', type: 'number', min: 1, max: 30, step: 0.5 },
    { key: 'runSpeed', label: 'Run speed (Shift)', type: 'number', min: 1, max: 40, step: 0.5 },
    { key: 'jumpSpeed', label: 'Jump speed (0 = no jump)', type: 'number', min: 0, max: 25, step: 0.5 },
    { key: 'gravity', label: 'Gravity', type: 'number', min: 2, max: 50, step: 1 },
    { key: 'floorY', label: 'Base floor Y', type: 'number', min: -50, max: 50, step: 0.5 },
    { key: 'autoFlipSprite', label: 'Auto-flip Sprite3D left/right', type: 'boolean' },
    { key: 'idleClip', label: 'Idle sprite clip', type: 'text' },
    { key: 'walkClip', label: 'Walk sprite clip', type: 'text' },
    { key: 'runClip', label: 'Run sprite clip', type: 'text' },
  ],
  inputs: [],
  outputs: [
    { name: 'moving', label: 'Moving' },
    { name: 'grounded', label: 'On ground' },
  ],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(ctx, e, s) {
    ensureT3(e);
    if (!e.has(C3D.Collider3D)) {
      e.set(C3D.Collider3D, makeCollider3D({ shape: 'capsule', radius: 0.36, height: 1.5, offsetY: 0.75 }));
    }
    const st = stateOf(e, 'topDown25d', () => ({ vy: 0, grounded: true }));

    const ix = (ctx.input.down('move_right') ? 1 : 0) - (ctx.input.down('move_left') ? 1 : 0);
    const iz = (ctx.input.down('move_down') ? 1 : 0) - (ctx.input.down('move_up') ? 1 : 0);
    const len = Math.hypot(ix, iz);
    const running = ctx.input.down('run');
    const speed = running ? s.runSpeed : s.speed;

    const dx = len > 0.01 ? (ix / len) * speed * ctx.dt : 0;
    const dz = len > 0.01 ? (iz / len) * speed * ctx.dt : 0;

    if (s.jumpSpeed > 0 && ctx.input.pressed('jump') && st.grounded) {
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
      { floorY: s.floorY, stepHeight: 0.45 },
    );

    if (slide.grounded) {
      st.vy = Math.max(0, st.vy);
      st.grounded = true;
    } else {
      st.grounded = false;
    }

    const sp = e.get<Sprite3D>(C3D.Sprite3D);
    if (sp) {
      if (s.autoFlipSprite && ix !== 0) sp.flipX = ix < 0;
      if (len > 0.01) {
        // Map (ix, iz) to Tilewright 8-way facing (0=N, 2=E, 4=S, 6=W)
        const angle = Math.atan2(ix, -iz);
        sp.facing = (Math.round((angle / (Math.PI * 2)) * 8) + 8) % 8;
        const want = running && s.runClip ? s.runClip : s.walkClip;
        if (want) sp.clip = want;
      } else if (s.idleClip) {
        sp.clip = s.idleClip;
      }
    }

    setOutput(e, 'moving', len > 0.01);
    setOutput(e, 'grounded', st.grounded);
  },
});

// ---------- 3. 2.5D Parallax Background Layer ----------

export interface ParallaxLayer3DSettings {
  parallaxX: number;
  parallaxY: number;
}

export const parallaxLayer3d = defineBehavior<ParallaxLayer3DSettings>({
  id: 'parallaxLayer3d',
  name: '2.5D Parallax Background Layer',
  category: '3D & Mocap',
  description: 'Moves a background Sprite3D or 3D scenery layer smoothly at a fraction of the camera scroll for rich 2.5D side-scroller depth.',
  phase: 'actuator',
  defaults: { parallaxX: 0.4, parallaxY: 0.15 },
  fields: [
    { key: 'parallaxX', label: 'Horizontal parallax (0 = world, 1 = locked to camera)', type: 'number', min: -1, max: 1, step: 0.05 },
    { key: 'parallaxY', label: 'Vertical parallax', type: 'number', min: -1, max: 1, step: 0.05 },
  ],
  inputs: [],
  outputs: [],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(_ctx, e, s) {
    const t3 = ensureT3(e);
    const st = stateOf(e, 'parallaxLayer3d', () => ({
      originX: t3.x,
      originY: t3.y,
      camStartX: camera3dState.pos.x,
      camStartY: camera3dState.pos.y,
    }));
    t3.x = st.originX + (camera3dState.pos.x - st.camStartX) * s.parallaxX;
    t3.y = st.originY + (camera3dState.pos.y - st.camStartY) * s.parallaxY;
  },
});

// ---------- 4. Event Sheet Actions for 2D-in-3D / 2.5D ----------

registerAction({
  id: 'setSprite3dClip',
  label: 'Set 2D Sprite3D animation clip',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Sprite3D entity'),
    { key: 'clip', label: 'Clip name', type: 'text', default: 'idle' },
    { key: 'speed', label: 'Playback speed', type: 'number', default: 1, min: 0.1, max: 4, step: 0.1 },
  ],
  describe: (p, n) => `set Sprite3D clip of ${describeRef(str(p, 'target'), n)} to "${str(p, 'clip')}"`,
  run: (ctx, p, row) => {
    const clip = str(p, 'clip');
    const spd = num(p, 'speed', 1);
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const sp = e.get<Sprite3D>(C3D.Sprite3D);
      if (sp) {
        sp.clip = clip;
        sp.playbackSpeed = spd;
      }
    }
  },
});

registerAction({
  id: 'setSprite3dFlip',
  label: 'Flip 2D Sprite3D horizontally',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Sprite3D entity'),
    { key: 'flipX', label: 'Flip X (face left)', type: 'boolean', default: true },
  ],
  describe: (p, n) => `set Sprite3D flipX=${Boolean(p.flipX)} on ${describeRef(str(p, 'target'), n)}`,
  run: (ctx, p, row) => {
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const sp = e.get<Sprite3D>(C3D.Sprite3D);
      if (sp) sp.flipX = Boolean(p.flipX);
    }
  },
});

registerAction({
  id: 'setCamera3dMode',
  label: 'Switch 3D camera mode (Top-Down / Side-Scroller / HD-2D / 3D)',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Camera3D entity'),
    {
      key: 'mode',
      label: 'Camera mode',
      type: 'select',
      default: 'hd2d',
      options: [
        { value: 'topDown', label: 'Top-Down (Non-Isometric)' },
        { value: 'sideScroller', label: '2.5D Side-Scroller' },
        { value: 'hd2d', label: 'HD-2D Diorama' },
        { value: 'thirdPerson', label: '3D Third-Person' },
        { value: 'firstPerson', label: '3D First-Person' },
        { value: 'isometric', label: '3D Isometric' },
        { value: 'fixed', label: 'Fixed' },
      ],
    },
  ],
  describe: (p, n) => `switch ${describeRef(str(p, 'target'), n)} camera to ${str(p, 'mode')}`,
  run: (ctx, p, row) => {
    const mode = (str(p, 'mode') || 'hd2d') as Camera3DFollowMode;
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const cam = e.get<Camera3D>(C3D.Camera3D);
      if (cam) cam.followMode = mode;
    }
  },
});
