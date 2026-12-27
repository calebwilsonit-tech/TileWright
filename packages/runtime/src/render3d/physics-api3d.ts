/** Serializable settings shared by the runtime and the in-game TypeScript API. */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Body3D {
  mode: 'static' | 'dynamic' | 'kinematic';
  mass: number;
  gravityScale: number;
  drag: number;
  bounciness: number;
  lockRotation: boolean;
  /** Surface friction coefficient (0..1, default 0.5). */
  friction?: number;
  /** Current linear velocity X, Y, Z (runtime / initial velocity). */
  vx?: number;
  vy?: number;
  vz?: number;
  /** Angular velocity around world X, Y and Z, in radians per second. */
  wx?: number;
  wy?: number;
  wz?: number;
  angularDrag?: number;
  /** Continuous collision detection. Defaults to true for dynamic bodies. */
  ccd?: boolean;
  /** Whether the body is currently resting on a surface (updated by 3D physics). */
  grounded?: boolean;
}

export type Collider3DShape = 'box' | 'sphere' | 'capsule' | 'cylinder' | 'convex' | 'trimesh' | 'heightfield';

export interface Collider3D {
  shape: Collider3DShape;
  /** Box width / height / depth (for 'box'). */
  w: number;
  h: number;
  d: number;
  /** Radius for 'sphere' / 'capsule' / 'cylinder'. */
  radius: number;
  /** Total height for 'capsule' / 'cylinder'. */
  height: number;
  /** Center offset from entity Transform3D origin. */
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  /** Trigger volume (detects overlaps & fires events without blocking physical motion). */
  isTrigger: boolean;
  /** Collision layer bitmask (default 1). */
  layer?: number;
  /** Collision filter bitmask (default 0xffff). */
  mask?: number;
  /** Tyre surface identifier. Defaults to the mesh material surface or "default". */
  surface?: string;
  /** Local XYZ triples for a convex hull or triangle mesh. */
  vertices?: number[];
  /** Triangle index triples for a triangle mesh. */
  indices?: number[];
  /** Height samples in rows along Z, from the negative X/Z corner. */
  heightfield?: { rows: number; columns: number; heights: number[] };
}

export interface Joint3D {
  kind: 'fixed' | 'ball' | 'hinge' | 'slider' | 'spring' | 'rope';
  /** Target scene entity ID, or live numeric entity ID when created from code. */
  target: string | number;
  anchor?: Vec3;
  targetAnchor?: Vec3;
  axis?: Vec3;
  /** Hinge limits in radians, slider limits in meters. */
  limits?: [number, number];
  length?: number;
  stiffness?: number;
  damping?: number;
  contacts?: boolean;
}


export type VehiclePreset3D = 'rally' | 'buggy' | 'kart' | 'truck';

export interface TyreCurve3D {
  /** Slip ratio for longitudinal response, radians of slip angle for lateral response. */
  peakSlip: number;
  peakGrip: number;
  slideSlip: number;
  slideGrip: number;
}

export interface TyreSurface3D {
  longitudinal: TyreCurve3D;
  lateral: TyreCurve3D;
  rollingResistance: number;
}

export interface VehicleWheel3D {
  /** Wheel pivot as a child of the chassis. Its local +X is the axle, +Z points forward. */
  node?: string | number;
  /** Suspension mount in chassis-local meters, at zero extension. */
  connection: Vec3;
  /** Wheels sharing an axle name are linked by the anti-roll bar. */
  axle: string;
  radius: number;
  restLength: number;
  travel: number;
  spring: number;
  compressionDamping: number;
  reboundDamping: number;
  /** Effective rotational inertia in kg·m². */
  inertia: number;
  /** Steer, engine torque and brake multipliers. Zero disables the associated force. */
  steer: number;
  drive: number;
  brake: number;
  handbrake: number;
}

export interface VehicleEngine3D {
  idleRpm: number;
  redlineRpm: number;
  upshiftRpm: number;
  downshiftRpm: number;
  /** Points should be in increasing RPM order. Torque is in N·m. */
  torque: Array<{ rpm: number; torque: number }>;
  /** Forward gear ratios, first gear at index 0. */
  gears: number[];
  reverseRatio: number;
  finalDrive: number;
  efficiency: number;
  engineBraking: number;
  automatic: boolean;
  shiftTime: number;
}

export interface VehicleBindings3D {
  throttle: string;
  brakeReverse: string;
  left: string;
  right: string;
  handbrake: string;
  /** Puts the car back on its wheels. */
  reset?: string;
}

export interface Vehicle3D {
  wheels: VehicleWheel3D[];
  engine: VehicleEngine3D;
  surfaces: Record<string, TyreSurface3D>;
  /** Maximum steering angle in degrees, and rate of approach in inverse seconds. */
  maxSteer: number;
  steerResponse: number;
  /** Speed in m/s at which steering range is halved. */
  highSpeedSteer: number;
  /** Anti-roll force per meter of left/right difference in spring compression. */
  antiRoll: number;
  brakeTorque: number;
  handbrakeTorque: number;
  handbrakeGrip: number;
  /** Quadratic drag and vertical aerodynamic load coefficients (N / (m/s)²). */
  aeroDrag: number;
  downforce: number;
  /** Player actions that drive this vehicle. Leave it out to drive it from a script. */
  bindings?: VehicleBindings3D;
}

export type VehicleSettings3D = Partial<Omit<Vehicle3D, 'engine'>> & { engine?: Partial<VehicleEngine3D> };

export interface VehicleInput3D {
  throttle?: number;
  /** [-1, 1], with positive steering to the driver's right. */
  steer?: number;
  brake?: number;
  handbrake?: number;
  /** -1 reverse, 0 neutral, 1..N forward. Omit to let the configured transmission shift. */
  gear?: number;
}

export interface WheelState3D {
  grounded: boolean;
  suspensionLength: number;
  normalLoad: number;
  angularSpeed: number;
  spin: number;
  steer: number;
  slipRatio: number;
  slipAngle: number;
  surface: string | null;
}

export interface VehicleState3D {
  /** Forward speed in m/s; negative when rolling backward. */
  speed: number;
  /** Which way the nose points, in degrees: 0 is +Z, 90 is +X. (Use this, not `ry`, which is only part of a tilted rotation.) */
  heading: number;
  gear: number;
  rpm: number;
  steering: number;
  shiftRemaining: number;
  wheels: WheelState3D[];
}
