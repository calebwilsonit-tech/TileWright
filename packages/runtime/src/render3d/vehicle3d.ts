import type RAPIER from '@dimforge/rapier3d-compat';
import { Euler, Quaternion, Vector3 } from 'three';
import type { Entity } from '../scene/world';
import type { PhysicsTransforms3D } from './collision-shapes3d';
import type {
  TyreCurve3D, TyreSurface3D, Vehicle3D, VehicleInput3D, VehiclePreset3D, VehicleSettings3D, VehicleState3D, VehicleWheel3D, WheelState3D,
} from './physics-api3d';
import { C3D, makeBody3D, makeCollider3D, type Body3D, type Transform3D } from './types';

export type {
  TyreCurve3D, TyreSurface3D, Vehicle3D, VehicleBindings3D, VehicleEngine3D, VehicleInput3D, VehiclePreset3D, VehicleSettings3D, VehicleState3D, VehicleWheel3D, WheelState3D,
} from './physics-api3d';

const rad = Math.PI / 180;
const xAxis = new Vector3(1, 0, 0);
const yAxis = new Vector3(0, 1, 0);
const zAxis = new Vector3(0, 0, 1);

export const VEHICLE_PRESETS_3D = ['rally', 'buggy', 'kart', 'truck'] as const;

const chassis = {
  rally: { mass: 1100, width: 1.72, track: 1.65, length: 3.3, wheelbase: 2.4, radius: 0.34, mountY: 0.04, height: 0.58, offsetY: 0.03, spring: 22000, torque: 410, restLength: 0.40, travel: 0.28, rearDrive: 1, frontDrive: 0.42, antiRoll: 5500 },
  buggy: { mass: 930, width: 1.7, track: 1.9, length: 3.25, wheelbase: 2.2, radius: 0.48, mountY: 0.76, height: 0.64, offsetY: 0.63, spring: 24000, torque: 320, restLength: 0.38, travel: 0.28, rearDrive: 1, frontDrive: 0.55, antiRoll: 6500 },
  kart: { mass: 170, width: 0.9, track: 1.05, length: 1.6, wheelbase: 1.15, radius: 0.15, mountY: 0, height: 0.24, offsetY: 0, spring: 25000, torque: 35, restLength: 0.11, travel: 0.06, rearDrive: 1, frontDrive: 0, antiRoll: 4500 },
  truck: { mass: 2400, width: 2.02, track: 1.96, length: 4.6, wheelbase: 3.05, radius: 0.43, mountY: 0.06, height: 0.9, offsetY: 0.08, spring: 52000, torque: 640, restLength: 0.42, travel: 0.30, rearDrive: 1, frontDrive: 0.85, antiRoll: 12000 },
} satisfies Record<VehiclePreset3D, Record<string, number>>;

const asphalt: TyreSurface3D = {
  longitudinal: { peakSlip: 0.14, peakGrip: 1.18, slideSlip: 0.8, slideGrip: 0.74 },
  lateral: { peakSlip: 0.16, peakGrip: 1.14, slideSlip: 0.75, slideGrip: 0.72 },
  rollingResistance: 0.015,
};
const sand: TyreSurface3D = {
  longitudinal: { peakSlip: 0.28, peakGrip: 0.98, slideSlip: 1.1, slideGrip: 0.72 },
  lateral: { peakSlip: 0.28, peakGrip: 0.96, slideSlip: 1.05, slideGrip: 0.70 },
  rollingResistance: 0.028,
};
const gravel: TyreSurface3D = {
  longitudinal: { peakSlip: 0.22, peakGrip: 1.04, slideSlip: 1.0, slideGrip: 0.74 },
  lateral: { peakSlip: 0.24, peakGrip: 1.0, slideSlip: 0.9, slideGrip: 0.70 },
  rollingResistance: 0.022,
};

export function vehiclePreset3D(preset: VehiclePreset3D, settings?: VehicleSettings3D) {
  const p = chassis[preset];
  const wheels: VehicleWheel3D[] = [];
  for (const front of [true, false]) {
    for (const side of [-1, 1]) {
      const fullDamping = 2 * Math.sqrt(p.spring * p.mass / 4);
      wheels.push({
        axle: front ? 'front' : 'rear',
        connection: { x: side * p.track / 2, y: p.mountY, z: (front ? 1 : -1) * p.wheelbase / 2 },
        radius: p.radius, restLength: p.restLength, travel: p.travel, spring: p.spring,
        compressionDamping: fullDamping * 0.25, reboundDamping: fullDamping * 0.45,
        inertia: p.mass * p.radius * p.radius * 0.022,
        steer: front ? 1 : 0, drive: front ? p.frontDrive : p.rearDrive, brake: front ? 1 : 0.75, handbrake: front ? 0 : 1,
      });
    }
  }
  const vehicle: Vehicle3D = {
    wheels, surfaces: structuredClone({ default: asphalt, asphalt, sand, dirt: gravel, gravel, rock: asphalt }),
    maxSteer: 34, steerResponse: 5.5, highSpeedSteer: 13, antiRoll: p.antiRoll,
    brakeTorque: p.mass * 2.1, handbrakeTorque: p.mass * 2.4, handbrakeGrip: 0.38,
    aeroDrag: p.width * 0.38, downforce: preset === 'rally' ? 1.35 : 0.45,
    ...structuredClone(settings ?? {}),
    engine: {
      idleRpm: 950, redlineRpm: 7200, upshiftRpm: 6350, downshiftRpm: 2900, reverseRatio: 3.35,
      finalDrive: preset === 'kart' ? 5 : 4.2, gears: preset === 'kart' ? [2.3] : [3.25, 2.12, 1.56, 1.22, 1, 0.83],
      torque: [{ rpm: 950, torque: p.torque * 0.75 }, { rpm: 3800, torque: p.torque }, { rpm: 7200, torque: p.torque * 0.72 }],
      efficiency: 0.9, engineBraking: p.torque * 0.12, automatic: true, shiftTime: 0.06,
      ...structuredClone(settings?.engine ?? {}),
    },
  };
  return {
    vehicle,
    body: makeBody3D({ mass: p.mass, gravityScale: preset === 'rally' ? 11.0 / 18 : 9.81 / 18, drag: 0.012, angularDrag: 0.14, lockRotation: false, bounciness: 0.03, friction: 0.42 }),
    collider: makeCollider3D({ w: p.width, h: p.height, d: p.length, offsetY: p.offsetY, offsetZ: preset === 'buggy' ? -0.12 : 0 }),
  };
}

/** Install the preset with its chassis and collision dimensions. */
export function attachVehicle3D(entity: Entity, preset: VehiclePreset3D, settings?: VehicleSettings3D): void {
  const { body, collider, vehicle } = vehiclePreset3D(preset, settings);
  entity.set(C3D.Body3D, body).set(C3D.Collider3D, collider).set(C3D.Vehicle3D, vehicle);
  entity.remove('state:vehicle3d');
}

export function configureVehicle3D(entity: Entity, settings: VehicleSettings3D): boolean {
  const vehicle = entity.get<Vehicle3D>(C3D.Vehicle3D);
  if (!vehicle) return false;
  const next = structuredClone(settings);
  const engine = { ...vehicle.engine, ...next.engine };
  entity.set<Vehicle3D>(C3D.Vehicle3D, { ...vehicle, ...next, engine });
  return true;
}

const controls = new WeakMap<Entity, VehicleInput3D>();

/** Hold these controls until the next call. Returns false when the given entity has no vehicle. */
export function setVehicleInput3D(entity: Entity, input: VehicleInput3D): boolean {
  if (!entity.has(C3D.Vehicle3D)) return false;
  controls.set(entity, { ...input });
  return true;
}

export function vehicleState3D(entity: Entity): VehicleState3D | null {
  const state = entity.get<VehicleState3D>('state:vehicle3d');
  return state ? structuredClone(state) : null;
}

/** The part of the game's input a driver uses. */
export interface VehicleDriver3D {
  down(action: string): boolean;
  pressed(action: string): boolean;
  value(action: string): number;
}

/** Drive every vehicle that has `bindings` from the player's buttons. Called once per tick, before physics. */
export function driveVehicles3D(entities: Iterable<Entity>, input: VehicleDriver3D): void {
  for (const entity of entities) {
    const bind = entity.get<Vehicle3D>(C3D.Vehicle3D)?.bindings;
    if (!bind) continue;
    const state = entity.get<VehicleState3D>('state:vehicle3d');
    if (bind.reset && input.pressed(bind.reset)) resetVehicle3D(entity);
    const forward = input.value(bind.throttle);
    const back = input.value(bind.brakeReverse);
    const speed = state?.speed ?? 0;
    // the same two buttons: brake all the way down first, then pull away in reverse
    const reversing = back > 0 && forward === 0 && speed < 0.15;
    const stopping = forward > 0 && speed < -0.15;
    setVehicleInput3D(entity, {
      throttle: reversing ? back : stopping ? 0 : forward,
      brake: reversing ? 0 : stopping ? forward : back,
      steer: input.value(bind.right) - input.value(bind.left),
      handbrake: input.value(bind.handbrake),
      gear: reversing ? -1 : undefined,
    });
  }
}

/** Stand a vehicle upright where it is, facing the way it faced, at rest. */
export function resetVehicle3D(entity: Entity): boolean {
  const t = entity.get<Transform3D>(C3D.Transform3D);
  const body = entity.get<Body3D>(C3D.Body3D);
  if (!t || !body || !entity.has(C3D.Vehicle3D)) return false;
  const heading = entity.get<VehicleState3D>('state:vehicle3d')?.heading ?? t.ry;
  Object.assign(t, { y: t.y + 1, rx: 0, ry: heading, rz: 0 });
  Object.assign(body, { vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0 });
  entity.remove('state:vehicle3d');
  return true;
}

function clamped(value: number | undefined, min: number, max: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value!)) : 0;
}

function brakeWheel(speed: number, amount: number): number {
  return Math.sign(speed) * Math.max(0, Math.abs(speed) - amount);
}

function tyreGrip(curve: TyreCurve3D, slip: number): number {
  const amount = Math.abs(slip);
  const peakSlip = Math.max(0.001, curve.peakSlip);
  if (amount < peakSlip) {
    const x = amount / peakSlip;
    return Math.max(0, curve.peakGrip * x * (2 - x));
  }
  const slide = clamped((amount - peakSlip) / Math.max(0.001, curve.slideSlip - peakSlip), 0, 1);
  return Math.max(0, curve.peakGrip + (curve.slideGrip - curve.peakGrip) * slide);
}

function velocityAt(body: RAPIER.RigidBody, point: Vector3): Vector3 {
  const offset = point.clone().sub(body.worldCom());
  return new Vector3().copy(body.angvel()).cross(offset).add(body.linvel());
}

function wheelState(wheel: VehicleWheel3D): WheelState3D {
  return {
    grounded: false, suspensionLength: wheel.restLength + wheel.travel, normalLoad: 0, angularSpeed: 0,
    spin: 0, steer: 0, slipRatio: 0, slipAngle: 0, surface: null,
  };
}

function engineTorque(config: Vehicle3D, rpm: number): number {
  const { torque } = config.engine;
  const first = torque[0];
  if (!first) return 0;
  if (rpm <= first.rpm) return first.torque;
  for (let i = 1; i < torque.length; i++) {
    const b = torque[i]!;
    if (rpm > b.rpm) continue;
    const a = torque[i - 1]!;
    return a.torque + (b.torque - a.torque) * clamped((rpm - a.rpm) / Math.max(1, b.rpm - a.rpm), 0, 1);
  }
  return torque.at(-1)!.torque;
}

function driveTorque(cfg: Vehicle3D, state: VehicleState3D, input: VehicleInput3D, dt: number): number {
  const e = cfg.engine;
  const throttle = clamped(input.throttle, 0, 1);
  state.shiftRemaining = Math.max(0, state.shiftRemaining - dt);
  const driven = cfg.wheels.reduce((sum, w) => sum + Math.max(0, w.drive), 0);
  const wheelRpm = cfg.wheels.reduce((sum, w, i) => sum + Math.abs(state.wheels[i]!.angularSpeed) * Math.max(0, w.drive), 0)
    * 60 / (2 * Math.PI * Math.max(1e-4, driven));
  const ratioFor = (gear: number): number => (gear === 0 ? 0 : gear < 0 ? -e.reverseRatio : e.gears[gear - 1] ?? 0) * e.finalDrive;
  const avgRadius = cfg.wheels.reduce((sum, w) => sum + w.radius, 0) / Math.max(1, cfg.wheels.length);
  const groundWheelRpm = Math.abs(state.speed) * 60 / (2 * Math.PI * Math.max(0.05, avgRadius));
  // Use chassis ground speed for upshift gating so sand wheelspin does not cause 1<->2 gear hunting.
  const shiftWheelRpm = Math.min(wheelRpm, Math.max(groundWheelRpm, wheelRpm * 0.65));
  const coupledRpm = shiftWheelRpm * Math.abs(ratioFor(state.gear));
  // With no gear asked for, an automatic pulls away forward again after reversing.
  let selected = e.automatic && state.gear < 1 && throttle > 0 ? Math.min(1, e.gears.length) : Math.min(state.gear, e.gears.length);
  if (input.gear !== undefined) selected = Math.trunc(clamped(input.gear, -1, e.gears.length));
  // (not while the driven wheels are in the air, where they spin up with nothing to push against)
  else if (e.automatic && state.gear > 0 && state.shiftRemaining === 0 && cfg.wheels.some((w, i) => w.drive > 0 && state.wheels[i]!.grounded)) {
    if (coupledRpm > e.upshiftRpm && state.gear < e.gears.length) selected++;
    else if (coupledRpm < e.downshiftRpm && state.gear > 1
      && shiftWheelRpm * Math.abs(ratioFor(state.gear - 1)) < e.upshiftRpm * 0.92) selected--;
  }
  if (selected !== state.gear) {
    const standstillFlip = Math.abs(state.speed) < 0.3 && ((selected === -1 && state.gear >= 0) || (selected === 1 && state.gear <= 0));
    state.gear = selected;
    state.shiftRemaining = standstillFlip ? 0 : Math.max(0, e.shiftTime);
  }
  const ratio = ratioFor(state.gear);
  const shifting = state.shiftRemaining > 0;
  const unloaded = state.gear === 0;
  const desiredRpm = unloaded ? e.idleRpm + throttle * (e.redlineRpm - e.idleRpm) : wheelRpm * Math.abs(ratio);
  state.rpm += (clamped(desiredRpm, e.idleRpm, Math.max(e.idleRpm, e.redlineRpm)) - state.rpm) * Math.min(1, dt * 14);
  if (unloaded || driven <= 0) return 0;
  const shiftScale = shifting ? 0.3 : 1;
  const limiter = wheelRpm * Math.abs(ratio) >= e.redlineRpm ? 0 : 1;
  const coast = Math.sign(state.speed * ratio) * (1 - throttle) * e.engineBraking * Math.min(1, Math.abs(state.speed) / 3);
  return (throttle * engineTorque(cfg, state.rpm) * limiter * shiftScale - coast) * ratio * e.efficiency / driven;
}

interface WheelContact {
  point: Vector3;
  normal: Vector3;
  forward: Vector3;
  lateral: Vector3;
  ground: RAPIER.RigidBody | null;
  speed: number;
  sideSpeed: number;
  compression: number;
  load: number;
  surface: string;
}

function poseWheel(entity: Entity, cfg: VehicleWheel3D, state: WheelState3D, transforms: PhysicsTransforms3D, entitiesById: ReadonlyMap<number, Entity>): void {
  const node = typeof cfg.node === 'number' ? entitiesById.get(cfg.node) : cfg.node ? transforms.entity(cfg.node) : undefined;
  if (!node || node === entity) return;
  const t = node.get<Transform3D>(C3D.Transform3D);
  const sceneId = entity.get<{ sceneId: string }>('meta')?.sceneId;
  if (!t || (sceneId && t.parent !== sceneId)) return;
  const rotation = new Quaternion().setFromAxisAngle(yAxis, state.steer).multiply(new Quaternion().setFromAxisAngle(xAxis, state.spin));
  const angles = new Euler().setFromQuaternion(rotation);
  Object.assign(t, { x: cfg.connection.x, y: cfg.connection.y - state.suspensionLength, z: cfg.connection.z, rx: angles.x / rad, ry: angles.y / rad, rz: angles.z / rad });
}

export interface WaterVolume3D {
  levelY: number;
  centerX: number;
  centerZ: number;
  halfW: number;
  halfD: number;
}

/** Called once per physics tick, before Rapier integrates the chassis and its contacts. */
export function simulateVehicle3D(
  entity: Entity,
  cfg: Vehicle3D,
  rigid: RAPIER.RigidBody,
  collider: RAPIER.Collider,
  world: RAPIER.World,
  transforms: PhysicsTransforms3D,
  entitiesById: ReadonlyMap<number, Entity>,
  surfaceOf: (handle: number) => string,
  rapier: typeof RAPIER,
  dt: number,
  gravityY = -18,
  water?: WaterVolume3D | null,
): void {
  if (!cfg.wheels?.length || !cfg.engine || !cfg.surfaces || collider.isSensor()) return;
  const rotation = new Quaternion().copy(rigid.rotation());
  const forward = zAxis.clone().applyQuaternion(rotation);
  const velocity = new Vector3().copy(rigid.linvel());
  const state = entity.get<VehicleState3D>('state:vehicle3d') ?? {
    speed: 0, heading: 0, rpm: cfg.engine.idleRpm, gear: cfg.engine.gears.length ? 1 : 0, steering: 0, shiftRemaining: 0, wheels: [],
  };
  entity.set('state:vehicle3d', state);
  // A vehicle that starts, or is loaded, at speed has wheels that already turn at that speed.
  state.wheels = cfg.wheels.map((wheel, i) => state.wheels[i]
    ?? { ...wheelState(wheel), angularSpeed: velocity.dot(forward) / Math.max(0.02, wheel.radius) });
  const input = controls.get(entity) ?? {};
  const throttleIn = clamped(input.throttle, 0, 1);
  const brakeIn = clamped(input.brake, 0, 1);
  const handbrakeIn = clamped(input.handbrake, 0, 1);
  const steerIn = clamped(input.steer, -1, 1);
  const hasDriveInput = throttleIn > 0.001 || (input.gear !== undefined && input.gear !== 0 && throttleIn > 0);
  const origin = new Vector3().copy(rigid.translation());
  const up = yAxis.clone().applyQuaternion(rotation);
  const down = up.clone().negate();
  const scale = new Vector3().setFromMatrixScale(transforms.matrix(entity));
  state.speed = velocity.dot(forward);
  state.heading = Math.atan2(forward.x, forward.z) / rad;
  const absSpeed = Math.abs(state.speed);
  const maxSteerRad = cfg.maxSteer * rad / (1 + absSpeed / Math.max(1, cfg.highSpeedSteer));
  // Subtle counter-steer assist when releasing steer mid-drift (forward only) so slides feel catchable on keyboard.
  let targetSteering = -steerIn * maxSteerRad;
  if (Math.abs(steerIn) < 0.05 && state.speed > 4) {
    const rightAxis = xAxis.clone().applyQuaternion(rotation);
    const slipRad = Math.atan2(velocity.dot(rightAxis), Math.max(2, state.speed));
    targetSteering = clamped(slipRad * 0.28, -maxSteerRad * 0.5, maxSteerRad * 0.5);
  }
  const returning = Math.abs(targetSteering) < Math.abs(state.steering);
  const baseRate = Math.max(0.5, cfg.steerResponse);
  const steerRate = returning ? Math.max(baseRate * 1.8, 9) : baseRate / (1 + absSpeed / 22);
  state.steering += (targetSteering - state.steering) * (1 - Math.exp(-steerRate * dt));
  const torque = driveTorque(cfg, state, input, dt);
  const contacts: Array<WheelContact | null> = [];
  let maxRate = 0;
  for (const [i, wheel] of cfg.wheels.entries()) {
    const wheelNow = state.wheels[i]!;
    wheelNow.steer = state.steering * wheel.steer;
    const mount = new Vector3().copy(wheel.connection).multiply(scale).applyQuaternion(rotation).add(origin);
    const length = Math.max(0, wheel.restLength + wheel.travel);
    const ray = new rapier.Ray(mount, down);
    const hit = world.castRayAndGetNormal(ray, wheel.radius + length, false, rapier.QueryFilterFlags.EXCLUDE_SENSORS, collider.collisionGroups(), undefined, rigid, (col) => !col.isSensor());
    if (!hit || new Vector3().copy(hit.normal).dot(up) < 0.25) {
      wheelNow.suspensionLength = length;
      contacts.push(null);
      continue;
    }
    const normal = new Vector3().copy(hit.normal);
    const point = new Vector3().copy(ray.pointAt(hit.toi));
    const floorBody = hit.collider.parent();
    const groundVelocity = floorBody ? velocityAt(floorBody, point) : new Vector3();
    const relative = velocityAt(rigid, point).sub(groundVelocity);
    const travel = wheel.radius > hit.toi ? 0 : hit.toi - wheel.radius;
    const compression = wheel.restLength - travel;
    const rate = -relative.dot(normal) / Math.max(0.25, normal.dot(up));
    maxRate = Math.max(maxRate, Math.abs(rate));
    const bump = Math.max(0, wheel.restLength - wheel.travel - travel) * wheel.spring * 2.0;
    const rawLoad = wheel.spring * compression + bump + (rate >= 0 ? wheel.compressionDamping : wheel.reboundDamping) * rate;
    const load = Math.max(0, Math.min(rigid.mass() * 28, rawLoad));
    const tangent = forward.clone().applyAxisAngle(up, wheelNow.steer).projectOnPlane(normal).normalize();
    const lateral = normal.clone().cross(tangent).normalize();
    wheelNow.suspensionLength = Math.max(wheel.restLength - wheel.travel, Math.min(length, travel));
    contacts.push({ point, normal, forward: tangent, lateral, ground: floorBody, speed: relative.dot(tangent),
      sideSpeed: relative.dot(lateral), compression, load, surface: surfaceOf(hit.collider.handle) });
  }
  const axles = new Map<string, number[]>();
  for (const [i, wheel] of cfg.wheels.entries()) {
    if (wheel.axle) axles.set(wheel.axle, [...(axles.get(wheel.axle) ?? []), i]);
  }
  for (const indices of axles.values()) {
    if (indices.length !== 2) continue;
    const left = contacts[indices[0]!] ?? null;
    const right = contacts[indices[1]!] ?? null;
    if (!left && !right) continue;
    const transfer = ((left?.compression ?? -cfg.wheels[indices[0]!]!.travel)
      - (right?.compression ?? -cfg.wheels[indices[1]!]!.travel)) * cfg.antiRoll;
    if (left) left.load = Math.max(0, left.load + transfer);
    if (right) right.load = Math.max(0, right.load - transfer);
  }

  const mass = rigid.mass();
  const groundedWheels = contacts.filter((c): c is WheelContact => c !== null);
  const groundedCount = Math.max(1, groundedWheels.length);
  const chassisInvMass = groundedCount / Math.max(1, mass);
  const totalLoad = groundedWheels.reduce((s, c) => s + c.load, 0);
  const anyDynamicGround = groundedWheels.some((c) => c.ground?.isDynamic());
  const parkedMode = !hasDriveInput && !anyDynamicGround && groundedWheels.length >= Math.min(3, cfg.wheels.length);
  const angVel = new Vector3().copy(rigid.angvel());
  const linSpeed = velocity.length();
  const angSpeed = angVel.length();

  // Continuous suspension forces integrate smoothly across Rapier's internal substeps alongside gravity,
  // avoiding the per-tick impulse sawtooth that makes a parked car jitter at rest.
  const wake = hasDriveInput || Math.abs(steerIn) > 0.01 || linSpeed > 0.01 || angSpeed > 0.01 || maxRate > 0.01 || groundedWheels.length < cfg.wheels.length;
  let waterSubSum = 0;
  for (const [i, wheel] of cfg.wheels.entries()) {
    const wheelNow = state.wheels[i]!;
    const contact = contacts[i];
    const inertia = Math.max(0.02, wheel.inertia);
    const radius = Math.max(0.02, wheel.radius);
    const handbrake = handbrakeIn * wheel.handbrake;
    const brake = brakeIn * wheel.brake * cfg.brakeTorque + handbrake * cfg.handbrakeTorque;
    let omega = brakeWheel(wheelNow.angularSpeed + torque * Math.max(0, wheel.drive) * dt / inertia, brake * dt / inertia);
    wheelNow.grounded = !!contact;
    wheelNow.slipRatio = wheelNow.slipAngle = wheelNow.normalLoad = 0;
    wheelNow.surface = contact?.surface ?? null;
    if (contact) {
      const { normal, point, load, speed, sideSpeed } = contact;
      const inWater = !!water && Math.abs(point.x - water.centerX) <= water.halfW && Math.abs(point.z - water.centerZ) <= water.halfD && point.y < water.levelY;
      const wheelSub = inWater ? clamped((water!.levelY - point.y) / Math.max(0.25, radius * 2), 0, 1) : 0;
      waterSubSum += wheelSub;
      const surface = cfg.surfaces[contact.surface] ?? cfg.surfaces.default ?? asphalt;
      const diff = omega * radius - speed;
      const slip = diff / Math.max(1.5, Math.abs(speed), Math.abs(omega * radius));
      const angle = Math.atan2(sideSpeed, Math.max(1.5, Math.abs(speed)));
      const hbGripScale = 1 - clamped(handbrake, 0, 1) * (1 - cfg.handbrakeGrip);
      const wetGripScale = 1 - wheelSub * 0.14;
      const speedBlend = Math.min(1, Math.hypot(speed, sideSpeed) / 1.2);
      const lateralGrip = (surface.lateral.peakGrip * (1 - speedBlend) + tyreGrip(surface.lateral, angle) * speedBlend) * hbGripScale * wetGripScale;
      const locked = omega === 0 && (brake >= load * radius * surface.longitudinal.peakGrip || (handbrake > 0.5 && Math.abs(speed) < 0.5));
      // Raise the tire friction Force Application Point 70% toward worldCom so the car leans realistically
      // without violent body roll or starving the lateral impulse clamp on tall colliders.
      const comY = rigid.worldCom().y;
      const fap = point.clone();
      fap.y = point.y + (comY - point.y) * 0.7;
      const leverY = fap.y - comY;
      const sideInvMass = chassisInvMass * (1 + (leverY * leverY) / 0.35);
      const longInvMass = chassisInvMass * (1 + (leverY * leverY) / 1.2);
      const longMass = longInvMass + (locked ? 0 : radius * radius / inertia);
      const baseRolling = !hasDriveInput && Math.abs(speed) < 0.25 ? Math.max(surface.rollingResistance, 0.22) : surface.rollingResistance;
      const rollingCoeff = baseRolling + wheelSub * 0.12;
      const rolling = Math.sign(speed) * Math.min(load * rollingCoeff * dt, Math.abs(speed) / longInvMass);
      // Locked wheels slide at slideGrip (not peakGrip) so handbraking smoothly breaks rear traction into a drift.
      const longGrip = locked ? surface.longitudinal.slideGrip : tyreGrip(surface.longitudinal, slip);
      let longImpulse = Math.sign(diff) * Math.min(load * longGrip * dt, Math.abs(diff) / longMass);
      let sideImpulse = -Math.sign(sideSpeed) * Math.min(load * lateralGrip * dt, Math.abs(sideSpeed) / sideInvMass);
      const usage = Math.hypot(longImpulse / Math.max(0.01, load * dt * surface.longitudinal.peakGrip),
        sideImpulse / Math.max(0.01, load * dt * surface.lateral.peakGrip));
      if (usage > 1) {
        longImpulse /= usage;
        sideImpulse /= usage;
      }
      if (!locked) omega -= longImpulse * radius / inertia;
      if (parkedMode && Math.abs(omega) < 0.05 && Math.abs(speed) < 0.05) omega = 0;

      // Apply suspension as continuous force; apply velocity-clamped tyre friction as impulse at the raised FAP.
      if (load > 0) {
        const suspForce = normal.clone().multiplyScalar(load);
        rigid.addForceAtPoint(suspForce, point, wake);
        if (contact.ground?.isDynamic()) contact.ground.applyImpulseAtPoint(suspForce.multiplyScalar(-dt), point, true);
      }
      const frictionImpulse = contact.forward.clone().multiplyScalar(longImpulse - rolling).addScaledVector(contact.lateral, sideImpulse);
      if (frictionImpulse.lengthSq() > 1e-12) {
        rigid.applyImpulseAtPoint(frictionImpulse, fap, wake);
        if (contact.ground?.isDynamic()) contact.ground.applyImpulseAtPoint(frictionImpulse.negate(), point, true);
      }
      Object.assign(wheelNow, { slipRatio: slip, slipAngle: angle, normalLoad: load });
    }
    wheelNow.angularSpeed = omega;
    wheelNow.spin = (wheelNow.spin + omega * dt) % (2 * Math.PI);
    poseWheel(entity, wheel, wheelNow, transforms, entitiesById);
  }

  // Static holding force & micro-jitter damping when parked (or braked to a stop on a slope).
  const holdingBrake = brakeIn > 0.25 || handbrakeIn > 0.25;
  const gScale = entity.get<Body3D>(C3D.Body3D)?.gravityScale ?? 1;
  const gVec = new Vector3(0, gravityY * gScale, 0);
  // Precompute hydrodynamic submersion & buoyancy so parked-in-water equilibrium accounts for buoyancy.
  let waterFraction = 0;
  let waterBuoyancy = 0;
  if (water) {
    const chassisInWater = Math.abs(origin.x - water.centerX) <= water.halfW && Math.abs(origin.z - water.centerZ) <= water.halfD && origin.y < water.levelY + 0.15;
    const chassisSub = chassisInWater ? clamped((water.levelY + 0.15 - origin.y) / 0.7, 0, 1) : 0;
    waterFraction = Math.max(chassisSub, waterSubSum / Math.max(1, cfg.wheels.length));
    if (waterFraction > 0.01) waterBuoyancy = mass * Math.abs(gVec.y) * (waterFraction * 0.35);
  }
  if (parkedMode && linSpeed < 0.25 && angSpeed < 0.25) {
    const avgNormal = new Vector3();
    for (const c of groundedWheels) avgNormal.add(c.normal);
    avgNormal.normalize();
    // Tangential gravity pulling the parked vehicle down the slope
    const gTan = gVec.clone().addScaledVector(avgNormal, -gVec.dot(avgNormal));
    const slopeForce = gTan.length() * mass;
    const holdRatio = holdingBrake ? 0.8 : 0.22;
    const maxHoldForce = totalLoad * holdRatio;
    if (slopeForce <= maxHoldForce) {
      const postLin = new Vector3().copy(rigid.linvel());
      const postAng = new Vector3().copy(rigid.angvel());
      const postLinSpd = postLin.length();
      const postAngSpd = postAng.length();
      // When the chassis is already essentially still and supported within static equilibrium,
      // cancel gravity exactly at COM and zero residual velocities so Rapier substeps stay rock-steady (0 mm shake/creep).
      const weightN = mass * Math.abs(gVec.y);
      const loadBalanced = Math.abs(totalLoad + waterBuoyancy - weightN) <= weightN * 0.12;
      if (postLinSpd < 0.03 && postAngSpd < 0.03 && maxRate < 0.03 && loadBalanced) {
        rigid.resetForces(false);
        rigid.resetTorques(false);
        rigid.addForce({ x: -gVec.x * mass, y: -gVec.y * mass, z: -gVec.z * mass }, false);
        rigid.setLinvel({ x: 0, y: 0, z: 0 }, false);
        rigid.setAngvel({ x: 0, y: 0, z: 0 }, false);
        for (const w of state.wheels) w.angularSpeed = 0;
        return;
      }
      if (slopeForce > 1e-6) {
        // Exact static counter-force along the slope so substeps introduce zero downhill creep.
        rigid.addForce(gTan.multiplyScalar(-mass), false);
      }
      if (postLinSpd < 0.12 && postAngSpd < 0.12) {
        rigid.setLinvel(postLin.multiplyScalar(0.5), false);
        rigid.setAngvel(postAng.multiplyScalar(0.5), false);
      }
    }
  }

  const airSpeed = velocity.length();
  if (airSpeed > 0.05) {
    const aero = velocity.clone().multiplyScalar(-cfg.aeroDrag * airSpeed).addScaledVector(down, cfg.downforce * airSpeed * airSpeed);
    rigid.addForce(aero, false);
  }

  // Hydrodynamic water drag & gentle buoyancy when driving through env.water.
  if (waterFraction > 0.01) {
    const dragForce = new Vector3(0, waterBuoyancy, 0);
    if (airSpeed > 0.15) {
      dragForce.addScaledVector(velocity, -mass * waterFraction * (0.45 + 0.022 * airSpeed));
    }
    rigid.addForce(dragForce, wake);
  }
}
