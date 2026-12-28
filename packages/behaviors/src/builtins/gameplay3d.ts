import {
  C,
  C3D,
  LEVEL_HEIGHT_3D,
  applyImpulse3D,
  camera3dState,
  heading3DRadians,
  makeAudioSource3D,
  makeBody3D,
  makeBoneSocket3D,
  makeCollider3D,
  makeIK3D,
  makeMesh3D,
  makeTransform3D,
  mocapHub,
  moveAndSlide3D,
  nav3dHub,
  entitiesInTrigger3D,
  raycast3D,
  sampleWorldGroundY,
  solveFootPlantIK,
  solveHeadLookAtIK,
  solveTwoBoneIK,
  spatialAudio3d,
  type AudioSource3D,
  type Body3D,
  type Collider3D,
  type Entity,
  type HumanoidPoseData,
  type IK3D,
  type Transform3D,
  type TransformIso,
  type Vec3,
} from '@tilewright/runtime';
import { defineBehavior, stateOf } from '../framework';
import { input, setOutput } from '../signals';
import {
  describeRef,
  entityParam,
  num,
  registerAction,
  registerCondition,
  resolveRef,
  str,
} from '../events/sheet';
import { addEventEntry } from '../events/catalog';

const DEG2RAD = Math.PI / 180;

function ensureT3(e: Entity): Transform3D {
  let t3 = e.get<Transform3D>(C3D.Transform3D);
  if (!t3) {
    const tIso = e.get<TransformIso>(C.Transform);
    t3 = makeTransform3D({ x: tIso?.x ?? 0, y: (tIso?.h ?? 0) * LEVEL_HEIGHT_3D, z: tIso?.y ?? 0 });
    e.set(C3D.Transform3D, t3);
  }
  return t3;
}

// ---------- 1. 3D Rigidbody Behavior ----------

export interface Rigidbody3DSettings {
  impulseStrength: number;
}

export const rigidbody3d = defineBehavior<Rigidbody3DSettings>({
  id: 'rigidbody3d',
  name: '3D Physics Rigidbody',
  category: '3D & Mocap',
  description: 'Enables real 3D gravity, bouncing, stacking, and wire-triggered impulses on this 3D object.',
  phase: 'actuator',
  defaults: { impulseStrength: 7.5 },
  fields: [{ key: 'impulseStrength', label: 'Wire impulse strength', type: 'number', min: 0.5, max: 50, step: 0.5 }],
  inputs: [
    { name: 'jump', label: 'Launch up' },
    { name: 'push', label: 'Push forward' },
  ],
  outputs: [{ name: 'grounded', label: 'On ground' }],
  requires: {
    [C3D.Transform3D]: makeTransform3D(),
    [C3D.Body3D]: makeBody3D({ mode: 'dynamic' }),
    [C3D.Collider3D]: makeCollider3D(),
  },
  update(_ctx, e, s) {
    const st = stateOf(e, 'rigidbody3d', () => ({ prevJump: false, prevPush: false }));
    const t3 = ensureT3(e);
    const body = e.get<Body3D>(C3D.Body3D);
    const jIn = input(e, 'jump');
    if (jIn && !st.prevJump) {
      applyImpulse3D(e, 0, s.impulseStrength, 0);
    }
    st.prevJump = jIn;

    const pIn = input(e, 'push');
    if (pIn && !st.prevPush) {
      const yaw = heading3DRadians(t3, body);
      applyImpulse3D(e, Math.sin(yaw) * s.impulseStrength, s.impulseStrength * 0.25, Math.cos(yaw) * s.impulseStrength);
    }
    st.prevPush = pIn;
    setOutput(e, 'grounded', Boolean(body?.grounded));
  },
});

// ---------- 2. 3D Trigger Volume Behavior ----------

export interface TriggerVolume3DSettings {
  filterTag: string;
  once: boolean;
  message: string;
}

export const triggerVolume3d = defineBehavior<TriggerVolume3DSettings>({
  id: 'triggerVolume3d',
  name: '3D Trigger Volume',
  category: '3D & Mocap',
  description: 'Detects when a tagged 3D entity (such as "player") enters this 3D zone and sends a wire signal.',
  phase: 'source',
  defaults: { filterTag: 'player', once: false, message: '' },
  fields: [
    { key: 'filterTag', label: 'Only detect tag (blank = any)', type: 'text' },
    { key: 'once', label: 'Fire only once', type: 'boolean' },
    { key: 'message', label: 'Optional message on enter', type: 'text' },
  ],
  inputs: [],
  outputs: [{ name: 'occupied', label: 'Occupied' }],
  requires: {
    [C3D.Transform3D]: makeTransform3D(),
    [C3D.Collider3D]: makeCollider3D({ shape: 'box', w: 2.5, h: 2.5, d: 2.5, offsetY: 1.25, isTrigger: true }),
  },
  update(ctx, e, s) {
    const col = e.get<Collider3D>(C3D.Collider3D);
    if (col) col.isTrigger = true;
    const st = stateOf(e, 'triggerVolume3d', () => ({ prevOn: false, firedOnce: false }));
    const ids = entitiesInTrigger3D(ctx.world, e.id);
    const matching = ids.filter((id) => {
      const other = ctx.world.get(id);
      if (!other) return false;
      return !s.filterTag || other.tags.has(s.filterTag);
    });
    const on = matching.length > 0 && !(s.once && st.firedOnce);
    if (on && !st.prevOn) {
      st.firedOnce = true;
      if (s.message) ctx.events.emit('message', { text: s.message });
    }
    st.prevOn = on;
    setOutput(e, 'occupied', on);
  },
});

// ---------- 3. 3D Shooter (Hitscan Raycast & Projectile) ----------

export interface Shooter3DSettings {
  mode: 'hitscan' | 'projectile';
  aimFromCamera: boolean;
  range: number;
  cooldown: number;
  impulse: number;
  projectileSpeed: number;
  projectileColor: number;
  targetTag: string;
}

export const shooter3d = defineBehavior<Shooter3DSettings>({
  id: 'shooter3d',
  name: '3D Shooter (Hitscan / Projectile)',
  category: '3D & Mocap',
  description: 'Fires 3D raycast hitscan shots or 3D projectiles along the active camera aim or character facing direction.',
  phase: 'actuator',
  defaults: {
    mode: 'hitscan',
    aimFromCamera: true,
    range: 60,
    cooldown: 0.25,
    impulse: 8,
    projectileSpeed: 22,
    projectileColor: 0xfacc15,
    targetTag: '',
  },
  fields: [
    {
      key: 'mode',
      label: 'Fire mode',
      type: 'select',
      options: [
        { value: 'hitscan', label: 'Instant Hitscan Raycast' },
        { value: 'projectile', label: 'Spawn 3D Projectile' },
      ],
    },
    { key: 'aimFromCamera', label: 'Aim from 3D camera crosshair', type: 'boolean' },
    { key: 'range', label: 'Max range (m)', type: 'number', min: 2, max: 200, step: 2 },
    { key: 'cooldown', label: 'Fire cooldown (s)', type: 'number', min: 0.05, max: 5, step: 0.05 },
    { key: 'impulse', label: 'Knockback impulse', type: 'number', min: 0, max: 40, step: 1 },
    { key: 'projectileSpeed', label: 'Projectile speed (m/s)', type: 'number', min: 2, max: 80, step: 1 },
    { key: 'targetTag', label: 'Only hit tag (optional)', type: 'text' },
  ],
  inputs: [{ name: 'fire', label: 'Fire' }],
  outputs: [{ name: 'hit', label: 'Hit target' }],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(ctx, e, s) {
    const st = stateOf(e, 'shooter3d', () => ({ cd: 0, hitPulse: 0 }));
    if (st.cd > 0) st.cd -= ctx.dt;
    if (st.hitPulse > 0) st.hitPulse -= ctx.dt;

    const wantFire = input(e, 'fire') || ctx.input.pressed('attack');
    if (wantFire && st.cd <= 0) {
      st.cd = Math.max(0.05, s.cooldown);
      const t3 = ensureT3(e);
      const yaw = heading3DRadians(t3, e.get<Body3D>(C3D.Body3D));
      const origin: Vec3 = s.aimFromCamera
        ? { ...camera3dState.pos }
        : { x: t3.x + Math.sin(yaw) * 0.5, y: t3.y + 1.35, z: t3.z + Math.cos(yaw) * 0.5 };
      const dir: Vec3 = s.aimFromCamera
        ? { ...camera3dState.forward }
        : { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) };

      if (s.mode === 'hitscan') {
        const hit = raycast3D(
          { world: ctx.world, map: ctx.map, terrain: ctx.runtime.terrain3d, compat: ctx.compat },
          origin,
          dir,
          { maxDistance: s.range, excludeEntityId: e.id, tag: s.targetTag || undefined, includeVisuals: true },
        );
        if (hit) {
          st.hitPulse = 0.15;
          if (hit.entity && s.impulse > 0) {
            applyImpulse3D(hit.entity, dir.x * s.impulse, Math.max(1.5, dir.y * s.impulse + 2), dir.z * s.impulse);
          }
          ctx.events.emit('hitscan3d-hit', {
            shooter: e.id,
            target: hit.entityId ?? null,
            kind: hit.kind,
            distance: hit.distance,
            x: hit.point.x,
            y: hit.point.y,
            z: hit.point.z,
          });
        }
      } else {
        const proj = ctx.world.spawn({ name: 'Projectile3D', tags: ['projectile3d'] });
        const spawnOrigin = {
          x: t3.x + dir.x * 0.8,
          y: t3.y + 1.35 + dir.y * 0.4,
          z: t3.z + dir.z * 0.8,
        };
        proj.set(C3D.Transform3D, makeTransform3D({ ...spawnOrigin, ry: (Math.atan2(dir.x, dir.z) * 180) / Math.PI }));
        proj.set(
          C3D.Mesh3D,
          makeMesh3D({
            shape: 'sphere',
            radius: 0.14,
            segments: 10,
            material: {
              color: s.projectileColor,
              emissive: s.projectileColor,
              emissiveIntensity: 1.5,
              roughness: 0.2,
              metalness: 0.1,
              opacity: 1,
              transparent: false,
              wireframe: false,
              doubleSided: false,
              flatShading: false,
              castShadow: false,
              receiveShadow: false,
            },
          }),
        );
        proj.set('behaviors', {
          projectile3d: {
            vx: dir.x * s.projectileSpeed,
            vy: dir.y * s.projectileSpeed,
            vz: dir.z * s.projectileSpeed,
            gravity: 2.5,
            lifetime: Math.max(0.5, s.range / Math.max(1, s.projectileSpeed)),
            impulse: s.impulse,
            ownerId: e.id,
          },
        });
      }
    }

    setOutput(e, 'hit', st.hitPulse > 0);
  },
});

// ---------- 4. 3D Projectile Behavior ----------

export interface Projectile3DSettings {
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  lifetime: number;
  impulse: number;
  ownerId: number;
}

export const projectile3d = defineBehavior<Projectile3DSettings>({
  id: 'projectile3d',
  name: '3D Projectile',
  category: '3D & Mocap',
  description: 'Flies forward in 3D space with optional gravity drop, detects 3D hits, applies knockback, and removes itself.',
  phase: 'control',
  defaults: { vx: 0, vy: 0, vz: 18, gravity: 2.5, lifetime: 3, impulse: 7, ownerId: -1 },
  fields: [
    { key: 'gravity', label: 'Gravity drop', type: 'number', min: 0, max: 30, step: 0.5 },
    { key: 'lifetime', label: 'Lifetime (s)', type: 'number', min: 0.2, max: 20, step: 0.2 },
    { key: 'impulse', label: 'Hit knockback', type: 'number', min: 0, max: 40, step: 1 },
  ],
  inputs: [],
  outputs: [],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(ctx, e, s) {
    const st = stateOf(e, 'projectile3d', () => ({ vx: s.vx, vy: s.vy, vz: s.vz, age: 0 }));
    st.age += ctx.dt;
    if (st.age >= s.lifetime) {
      ctx.world.destroy(e);
      return;
    }
    const t3 = ensureT3(e);
    st.vy -= s.gravity * ctx.dt;
    const dx = st.vx * ctx.dt;
    const dy = st.vy * ctx.dt;
    const dz = st.vz * ctx.dt;
    const stepLen = Math.hypot(dx, dy, dz);
    if (stepLen > 1e-4) {
      const hit = raycast3D(
        { world: ctx.world, map: ctx.map, terrain: ctx.runtime.terrain3d, compat: ctx.compat },
        { x: t3.x, y: t3.y, z: t3.z },
        { x: dx / stepLen, y: dy / stepLen, z: dz / stepLen },
        { maxDistance: stepLen + 0.15, excludeEntityId: s.ownerId >= 0 ? s.ownerId : e.id },
      );
      if (hit && hit.entityId !== e.id) {
        if (hit.entity && s.impulse > 0) {
          applyImpulse3D(hit.entity, (dx / stepLen) * s.impulse, 2.2, (dz / stepLen) * s.impulse);
        }
        ctx.events.emit('projectile3d-hit', {
          projectile: e.id,
          owner: s.ownerId,
          target: hit.entityId ?? null,
          kind: hit.kind,
          x: hit.point.x,
          y: hit.point.y,
          z: hit.point.z,
        });
        ctx.world.destroy(e);
        return;
      }
    }
    t3.x += dx;
    t3.y += dy;
    t3.z += dz;
  },
});

// ---------- 5. 3D NavMesh Pathfinding Agent ----------

export interface NavAgent3DSettings {
  targetTag: string;
  speed: number;
  stopDistance: number;
  repathInterval: number;
  turnSpeed: number;
}

export const navAgent3d = defineBehavior<NavAgent3DSettings>({
  id: 'navAgent3d',
  name: '3D NavMesh AI Agent',
  category: '3D & Mocap',
  description: 'Uses 3D NavMesh pathfinding to chase a tagged target while avoiding 3D walls, obstacles, and climbing ramps.',
  phase: 'control',
  defaults: {
    targetTag: 'player',
    speed: 3.4,
    stopDistance: 1.5,
    repathInterval: 0.45,
    turnSpeed: 8,
  },
  fields: [
    { key: 'targetTag', label: 'Target tag to chase', type: 'text' },
    { key: 'speed', label: 'Move speed (m/s)', type: 'number', min: 0.5, max: 20, step: 0.2 },
    { key: 'stopDistance', label: 'Stop distance (m)', type: 'number', min: 0.3, max: 15, step: 0.2 },
    { key: 'repathInterval', label: 'Repath interval (s)', type: 'number', min: 0.1, max: 5, step: 0.1 },
    { key: 'turnSpeed', label: 'Turn speed', type: 'number', min: 1, max: 25, step: 1 },
  ],
  inputs: [{ name: 'active', label: 'Active' }],
  outputs: [
    { name: 'moving', label: 'Moving' },
    { name: 'arrived', label: 'Arrived' },
  ],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(ctx, e, s) {
    const st = stateOf(e, 'navAgent3d', () => ({ path: [] as Vec3[], wpIdx: 0, timer: 0 }));
    const t3 = ensureT3(e);
    const target = ctx.world.withTag(s.targetTag)[0];
    if (!target || target.id === e.id) {
      setOutput(e, 'moving', false);
      setOutput(e, 'arrived', false);
      return;
    }
    const tt = target.get<Transform3D>(C3D.Transform3D);
    const ti = target.get<TransformIso>(C.Transform);
    const goal: Vec3 = {
      x: tt?.x ?? ti?.x ?? 0,
      y: tt?.y ?? (ti?.h ?? 0) * LEVEL_HEIGHT_3D,
      z: tt?.z ?? ti?.y ?? 0,
    };

    const distToGoal = Math.hypot(goal.x - t3.x, goal.z - t3.z);
    if (distToGoal <= s.stopDistance) {
      setOutput(e, 'moving', false);
      setOutput(e, 'arrived', true);
      return;
    }

    if (!nav3dHub.mesh) {
      nav3dHub.build(ctx.world, ctx.map, ctx.runtime.terrain3d);
    }

    st.timer -= ctx.dt;
    if (st.timer <= 0 || st.path.length === 0) {
      st.timer = Math.max(0.15, s.repathInterval);
      st.path = nav3dHub.findPath({ x: t3.x, y: t3.y, z: t3.z }, goal);
      st.wpIdx = st.path.length > 1 ? 1 : 0;
    }

    const wp = st.path[st.wpIdx] ?? goal;
    const dx = wp.x - t3.x;
    const dz = wp.z - t3.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.35 && st.wpIdx < st.path.length - 1) {
      st.wpIdx++;
    }

    if (d > 0.05) {
      const step = Math.min(d, s.speed * ctx.dt);
      const mx = (dx / d) * step;
      const mz = (dz / d) * step;
      moveAndSlide3D({ world: ctx.world, map: ctx.map, terrain: ctx.runtime.terrain3d, compat: ctx.compat }, e, mx, -0.1, mz, { stepHeight: 0.75 });
      const targetYaw = (Math.atan2(mx, mz) * 180) / Math.PI;
      const diff = ((targetYaw - t3.ry + 540) % 360) - 180;
      t3.ry += diff * Math.min(1, s.turnSpeed * ctx.dt);
      setOutput(e, 'moving', true);
      setOutput(e, 'arrived', false);
    } else {
      setOutput(e, 'moving', false);
      setOutput(e, 'arrived', false);
    }
  },
});

// ---------- 6. 3D Spatial Audio Source Behavior ----------

export interface AudioSource3DSettings {
  playOnStart: boolean;
}

export const audioSource3d = defineBehavior<AudioSource3DSettings>({
  id: 'audioSource3d',
  name: '3D Spatial Audio Emitter',
  category: '3D & Mocap',
  description: 'Plays a 3D positional HRTF sound at this entity\'s location with realistic distance attenuation & stereo panning.',
  phase: 'actuator',
  defaults: { playOnStart: true },
  fields: [{ key: 'playOnStart', label: 'Autoplay on start', type: 'boolean' }],
  inputs: [
    { name: 'play', label: 'Play' },
    { name: 'stop', label: 'Stop' },
  ],
  outputs: [{ name: 'playing', label: 'Playing' }],
  requires: {
    [C3D.Transform3D]: makeTransform3D(),
    [C3D.AudioSource3D]: makeAudioSource3D(),
  },
  update(_ctx, e, s) {
    const cfg = e.get<AudioSource3D>(C3D.AudioSource3D);
    if (!cfg || !cfg.clip) return;
    const t3 = ensureT3(e);
    const st = stateOf(e, 'audioSource3d', () => ({ started: false, prevPlay: false, prevStop: false }));

    if (!st.started) {
      st.started = true;
      if (s.playOnStart || cfg.autoplay) {
        void spatialAudio3d.playEntity(e.id, cfg, { x: t3.x, y: t3.y, z: t3.z });
      }
    }
    const pIn = input(e, 'play');
    if (pIn && !st.prevPlay) {
      void spatialAudio3d.playEntity(e.id, cfg, { x: t3.x, y: t3.y, z: t3.z });
    }
    st.prevPlay = pIn;

    const sIn = input(e, 'stop');
    if (sIn && !st.prevStop) {
      spatialAudio3d.stopEntity(e.id);
    }
    st.prevStop = sIn;

    spatialAudio3d.updateEntityPosition(e.id, { x: t3.x, y: t3.y, z: t3.z });
    setOutput(e, 'playing', spatialAudio3d.isEntityPlaying(e.id));
  },
});

// ---------- 7. 3D Animation State Machine (Smooth Crossfade) ----------

export interface AnimatorStateMachine3DSettings {
  idleClip: string;
  walkClip: string;
  runClip: string;
  jumpClip: string;
  actionClip: string;
  runSpeedThreshold: number;
  fadeDuration: number;
}

export const animatorStateMachine3d = defineBehavior<AnimatorStateMachine3DSettings>({
  id: 'animatorStateMachine3d',
  name: '3D Animation State Machine',
  category: '3D & Mocap',
  description: 'Automatically crossfades between Idle, Walk, Run, Jump, and Action 3D clips based on movement speed and wire inputs.',
  phase: 'actuator',
  defaults: {
    idleClip: '',
    walkClip: '',
    runClip: '',
    jumpClip: '',
    actionClip: '',
    runSpeedThreshold: 5.8,
    fadeDuration: 0.22,
  },
  fields: [
    { key: 'idleClip', label: 'Idle clip', type: 'text' },
    { key: 'walkClip', label: 'Walk clip', type: 'text' },
    { key: 'runClip', label: 'Run clip', type: 'text' },
    { key: 'jumpClip', label: 'Jump / Air clip', type: 'text' },
    { key: 'actionClip', label: 'Wire Action clip (e.g. Aim/Slash)', type: 'text' },
    { key: 'runSpeedThreshold', label: 'Run speed threshold (m/s)', type: 'number', min: 1, max: 20, step: 0.5 },
    { key: 'fadeDuration', label: 'Crossfade time (s)', type: 'number', min: 0, max: 1.5, step: 0.05 },
  ],
  inputs: [{ name: 'action', label: 'Trigger action clip' }],
  outputs: [],
  requires: { [C3D.Transform3D]: makeTransform3D() },
  update(ctx, e, s) {
    const t3 = ensureT3(e);
    const st = stateOf(e, 'animatorStateMachine3d', () => ({ prevX: t3.x, prevY: t3.y, prevZ: t3.z, currentState: '' }));
    const speedXZ = Math.hypot(t3.x - st.prevX, t3.z - st.prevZ) / Math.max(0.001, ctx.dt);
    const dy = (t3.y - st.prevY) / Math.max(0.001, ctx.dt);
    st.prevX = t3.x;
    st.prevY = t3.y;
    st.prevZ = t3.z;

    let desiredClip = s.idleClip;
    if (input(e, 'action') && s.actionClip) {
      desiredClip = s.actionClip;
    } else if (Math.abs(dy) > 1.2 && s.jumpClip) {
      desiredClip = s.jumpClip;
    } else if (speedXZ >= s.runSpeedThreshold && s.runClip) {
      desiredClip = s.runClip;
    } else if (speedXZ > 0.25 && s.walkClip) {
      desiredClip = s.walkClip;
    }

    if (desiredClip && desiredClip !== st.currentState) {
      if (mocapHub.playClipOnEntity(e.id, desiredClip, { loop: true, fadeDuration: s.fadeDuration })) {
        st.currentState = desiredClip;
      }
    }

    const pose = mocapHub.stepEntityClip(e.id, ctx.dt);
    if (pose) {
      mocapHub.pushEntityPose(e.id, pose, { body: true, face: true, rootMotion: true });
    }
  },
});

// ---------- 8. 3D Inverse Kinematics Behavior (Foot Plant + Head Look-At + Hand Reach) ----------

export interface IK3DBehaviorSettings {
  footIK: boolean;
  lookAtEnabled: boolean;
  lookAtTag: string;
}

export const ik3dBehavior = defineBehavior<IK3DBehaviorSettings>({
  id: 'ik3d',
  name: '3D Inverse Kinematics (IK)',
  category: '3D & Mocap',
  description: 'Plants character feet onto uneven slopes/stairs, turns head to look at a target, and reaches hands toward IK targets.',
  phase: 'actuator',
  defaults: { footIK: true, lookAtEnabled: true, lookAtTag: 'player' },
  fields: [
    { key: 'footIK', label: 'Foot-planting IK on slopes', type: 'boolean' },
    { key: 'lookAtEnabled', label: 'Head Look-At IK', type: 'boolean' },
    { key: 'lookAtTag', label: 'Head Look-At target tag', type: 'text' },
  ],
  inputs: [],
  outputs: [],
  requires: {
    [C3D.Transform3D]: makeTransform3D(),
    [C3D.IK3D]: makeIK3D(),
  },
  update(ctx, e, s) {
    const t3 = ensureT3(e);
    const cfg = e.get<IK3D>(C3D.IK3D) ?? makeIK3D({ footIK: s.footIK, lookAtEnabled: s.lookAtEnabled, lookAtTag: s.lookAtTag });
    const pose: HumanoidPoseData = { bones: {} };
    let changed = false;

    // 1. Foot-planting IK
    if (cfg.footIK && s.footIK) {
      const yaw = (t3.ry || 0) * DEG2RAD;
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      const leftG = sampleWorldGroundY(t3.x - rightX * 0.14, t3.z - rightZ * 0.14, ctx.map, ctx.runtime.terrain3d, t3.y);
      const rightG = sampleWorldGroundY(t3.x + rightX * 0.14, t3.z + rightZ * 0.14, ctx.map, ctx.runtime.terrain3d, t3.y);
      if (Math.abs(leftG - t3.y) > 0.02 || Math.abs(rightG - t3.y) > 0.02) {
        const fp = solveFootPlantIK(t3.y, leftG, rightG, cfg.footRayHeight ?? 0.6);
        Object.assign(pose.bones, fp.bones);
        pose.hipsOffset = fp.hipsOffset;
        changed = true;
      }
    }

    // 2. Head Look-At IK
    if (cfg.lookAtEnabled && s.lookAtEnabled && (cfg.lookAtTag || s.lookAtTag)) {
      const target = ctx.world.withTag(cfg.lookAtTag || s.lookAtTag)[0];
      if (target && target.id !== e.id) {
        const tt = target.get<Transform3D>(C3D.Transform3D);
        if (tt) {
          pose.bones.head = solveHeadLookAtIK(
            { x: t3.x, y: t3.y + 1.58, z: t3.z },
            t3.ry || 0,
            { x: tt.x, y: tt.y + 1.45, z: tt.z },
            cfg.lookAtMaxAngle ?? 65,
            cfg.lookAtWeight ?? 0.85,
          );
          changed = true;
        }
      }
    }

    // 3. Hand reach IK (optional target tags)
    if (cfg.rightHandTargetTag && (cfg.rightHandWeight ?? 0) > 0.05) {
      const target = ctx.world.withTag(cfg.rightHandTargetTag)[0];
      const tt = target?.get<Transform3D>(C3D.Transform3D);
      if (tt) {
        const yaw = -(t3.ry || 0) * DEG2RAD;
        const dx = tt.x - t3.x;
        const dy = tt.y - t3.y;
        const dz = tt.z - t3.z;
        const lx = dx * Math.cos(yaw) - dz * Math.sin(yaw);
        const lz = dx * Math.sin(yaw) + dz * Math.cos(yaw);
        const res = solveTwoBoneIK({ x: 0.22, y: 1.42, z: 0 }, { x: lx, y: dy, z: lz }, { x: 0.3, y: -0.2, z: -0.6 }, 0.3, 0.28);
        pose.bones.rightUpperArm = res.upperQuat;
        pose.bones.rightLowerArm = res.lowerQuat;
        changed = true;
      }
    }

    if (changed) {
      mocapHub.pushEntityPose(e.id, pose, { body: true, face: true, rootMotion: true });
    }
  },
});

// ---------- 9. Event Sheet Events, Conditions & Actions ----------

addEventEntry({ id: 'collision3d', label: 'a 3D rigidbody collides', entityLabel: 'collides in 3D' });
addEventEntry({ id: 'trigger3d-enter', label: 'an entity enters a 3D trigger volume', entityLabel: 'enters a 3D trigger' });
addEventEntry({ id: 'trigger3d-exit', label: 'an entity exits a 3D trigger volume', entityLabel: 'exits a 3D trigger' });
addEventEntry({ id: 'hitscan3d-hit', label: 'a 3D raycast shot hits something', entityLabel: 'hits with a 3D raycast' });
addEventEntry({ id: 'projectile3d-hit', label: 'a 3D projectile hits something', entityLabel: 'projectile hits in 3D' });

registerCondition({
  id: 'inTrigger3d',
  label: 'Entity is inside 3D trigger volume',
  category: '3D & Mocap',
  params: [entityParam('trigger', 'Trigger volume'), entityParam('who', 'Entity')],
  describe: (p, n) => `${describeRef(str(p, 'who'), n)} is inside 3D trigger ${describeRef(str(p, 'trigger'), n)}`,
  test: (ctx, p, row) => {
    const triggers = resolveRef(ctx, str(p, 'trigger'), row.picked);
    const whos = resolveRef(ctx, str(p, 'who'), row.picked);
    for (const tr of triggers) {
      const inside = entitiesInTrigger3D(ctx.world, tr.id);
      for (const w of whos) {
        if (inside.includes(w.id)) return true;
      }
    }
    return false;
  },
});

registerCondition({
  id: 'body3dGrounded',
  label: '3D rigidbody is on the ground',
  category: '3D & Mocap',
  params: [entityParam('target', '3D Entity')],
  describe: (p, n) => `${describeRef(str(p, 'target'), n)} is grounded in 3D`,
  test: (ctx, p, row) => {
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      if (e.get<Body3D>(C3D.Body3D)?.grounded) return true;
    }
    return false;
  },
});

registerCondition({
  id: 'raycast3dHits',
  label: '3D raycast forward hits tagged entity',
  category: '3D & Mocap',
  params: [
    entityParam('origin', 'From entity'),
    { key: 'tag', label: 'Target tag', type: 'text', default: 'enemy' },
    { key: 'range', label: 'Max range (m)', type: 'number', default: 25, min: 1, max: 200, step: 1 },
  ],
  describe: (p, n) => `3D raycast from ${describeRef(str(p, 'origin'), n)} hits "${str(p, 'tag')}" within ${num(p, 'range', 25)}m`,
  test: (ctx, p, row) => {
    const tag = str(p, 'tag');
    const range = num(p, 'range', 25);
    for (const e of resolveRef(ctx, str(p, 'origin'), row.picked)) {
      const t3 = e.get<Transform3D>(C3D.Transform3D);
      if (!t3) continue;
      const yaw = heading3DRadians(t3, e.get<Body3D>(C3D.Body3D));
      const hit = raycast3D(
        { world: ctx.world, map: ctx.map, terrain: ctx.runtime.terrain3d, compat: ctx.compat },
        { x: t3.x, y: t3.y + 1.3, z: t3.z },
        { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) },
        { maxDistance: range, excludeEntityId: e.id, includeVisuals: true },
      );
      if (hit?.entity && (!tag || hit.entity.tags.has(tag))) return true;
    }
    return false;
  },
});

registerAction({
  id: 'applyImpulse3d',
  label: 'Apply 3D physics impulse',
  category: '3D & Mocap',
  params: [
    entityParam('target', '3D Rigidbody'),
    { key: 'x', label: 'Impulse X', type: 'number', default: 0, step: 0.5 },
    { key: 'y', label: 'Impulse Y (up)', type: 'number', default: 8, step: 0.5 },
    { key: 'z', label: 'Impulse Z', type: 'number', default: 0, step: 0.5 },
  ],
  describe: (p, n) => `apply 3D impulse (${num(p, 'x')}, ${num(p, 'y')}, ${num(p, 'z')}) to ${describeRef(str(p, 'target'), n)}`,
  run: (ctx, p, row) => {
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      applyImpulse3D(e, num(p, 'x', 0), num(p, 'y', 8), num(p, 'z', 0));
    }
  },
});

registerAction({
  id: 'setVelocity3d',
  label: 'Set 3D rigidbody velocity',
  category: '3D & Mocap',
  params: [
    entityParam('target', '3D Rigidbody'),
    { key: 'x', label: 'VX', type: 'number', default: 0, step: 0.5 },
    { key: 'y', label: 'VY', type: 'number', default: 0, step: 0.5 },
    { key: 'z', label: 'VZ', type: 'number', default: 0, step: 0.5 },
  ],
  describe: (p, n) => `set 3D velocity of ${describeRef(str(p, 'target'), n)} to (${num(p, 'x')}, ${num(p, 'y')}, ${num(p, 'z')})`,
  run: (ctx, p, row) => {
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const b = e.get<Body3D>(C3D.Body3D);
      if (b) {
        b.vx = num(p, 'x', 0);
        b.vy = num(p, 'y', 0);
        b.vz = num(p, 'z', 0);
      }
    }
  },
});

registerAction({
  id: 'playSpatialSound3d',
  label: 'Play 3D spatial sound at entity',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Source entity'),
    { key: 'clip', label: 'Audio asset path', type: 'text', default: '' },
    { key: 'volume', label: 'Volume', type: 'number', default: 1, min: 0, max: 2, step: 0.1 },
    { key: 'maxDistance', label: 'Max distance (m)', type: 'number', default: 30, min: 2, max: 200, step: 2 },
  ],
  describe: (p, n) => `play 3D spatial sound "${str(p, 'clip')}" at ${describeRef(str(p, 'target'), n)}`,
  run: (ctx, p, row) => {
    const clip = str(p, 'clip');
    if (!clip) return;
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      const t3 = e.get<Transform3D>(C3D.Transform3D);
      if (t3) {
        void spatialAudio3d.playAt(clip, { x: t3.x, y: t3.y, z: t3.z }, {
          volume: num(p, 'volume', 1),
          maxDistance: num(p, 'maxDistance', 30),
        });
      }
    }
  },
});

registerAction({
  id: 'attachBoneSocket3d',
  label: 'Attach 3D object to character bone socket',
  category: '3D & Mocap',
  params: [
    entityParam('item', '3D Item (gun/sword/hat)'),
    entityParam('character', '3D Character'),
    {
      key: 'bone',
      label: 'Bone',
      type: 'select',
      default: 'rightHand',
      options: [
        { value: 'rightHand', label: 'Right Hand' },
        { value: 'leftHand', label: 'Left Hand' },
        { value: 'head', label: 'Head' },
        { value: 'chest', label: 'Chest / Back' },
        { value: 'hips', label: 'Hips / Belt' },
      ],
    },
  ],
  describe: (p, n) => `attach ${describeRef(str(p, 'item'), n)} to ${describeRef(str(p, 'character'), n)}'s ${str(p, 'bone') || 'rightHand'}`,
  run: (ctx, p, row) => {
    const chars = resolveRef(ctx, str(p, 'character'), row.picked);
    const hostChar = chars[0];
    if (!hostChar) return;
    const hostSceneId = hostChar.get<{ sceneId?: string }>('meta')?.sceneId ?? [...hostChar.tags][0] ?? '';
    for (const item of resolveRef(ctx, str(p, 'item'), row.picked)) {
      item.set(
        C3D.BoneSocket3D,
        makeBoneSocket3D({
          targetEntity: hostSceneId,
          bone: str(p, 'bone') || 'rightHand',
          enabled: true,
        }),
      );
    }
  },
});

registerAction({
  id: 'crossfadeMocapClip3d',
  label: 'Crossfade 3D character animation clip',
  category: '3D & Mocap',
  params: [
    entityParam('target', 'Character'),
    { key: 'clip', label: 'Clip name', type: 'text', default: '' },
    { key: 'fadeDuration', label: 'Crossfade time (s)', type: 'number', default: 0.25, min: 0, max: 2, step: 0.05 },
    { key: 'loop', label: 'Loop', type: 'boolean', default: true },
  ],
  describe: (p, n) => `crossfade ${describeRef(str(p, 'target'), n)} to "${str(p, 'clip')}" (${num(p, 'fadeDuration', 0.25)}s)`,
  run: (ctx, p, row) => {
    const clip = str(p, 'clip');
    if (!clip) return;
    for (const e of resolveRef(ctx, str(p, 'target'), row.picked)) {
      mocapHub.playClipOnEntity(e.id, clip, {
        loop: Boolean(p.loop ?? true),
        fadeDuration: num(p, 'fadeDuration', 0.25),
      });
    }
  },
});
