# 3D physics and vehicles

3D physics runs on [Rapier](https://rapier.rs) (`@dimforge/rapier3d-compat`, its WebAssembly is inside the script, so the game's Content-Security-Policy needs no change). It steps at a fixed 60 Hz in the editor's Play, exported games, the Playbot and tests alike, and the same inputs give the same result on the same build. 2D physics is separate ([physics.md](physics.md)).

## Bodies and colliders

| Component | What it does |
|---|---|
| `body3d` | `static`, `dynamic` or `kinematic`; mass, gravity scale, drag, friction, bounciness, linear (`vx`...) and angular (`wx`..., radians per second) velocity. `lockRotation: false` lets it tumble. Fast bodies are swept (`ccd`), so they do not pass through walls. |
| `collider3d` | `box`, `sphere`, `capsule`, `cylinder`, `convex` (`vertices`), `trimesh` (`vertices`, `indices`), `heightfield`. `isTrigger` detects without blocking. `layer` and `mask` filter. `surface` names the ground for tyres. |
| `joint3d` | `fixed`, `ball`, `hinge`, `slider`, `spring` or `rope` to another object. |

The terrain collider is made of the same triangles as the drawn ground. Dynamic bodies and character controllers recover to the ground surface after spawning or teleporting into it. A car needs its `vehicle3d` component to ride on its wheels: with only a body and collider it rests on its chassis.

Colliders provide solid geometry. A body without a collider takes its shape from its mesh. In new projects, tile maps and terrain use the default collision layer. Scenes without either have an invisible floor at Y=0. Older projects keep the Y=0 floor in every scene and support bodies on custom collision layers. The setting is in Project Settings → Compatibility.

In new projects, `game.physics3d.raycast` can hit meshes without colliders when given a `tag` or `includeVisuals: true`. Older projects include visible meshes by default. Set `includeVisuals: false` to skip them in either case.

Gravity is 18 m/s² at gravity scale 1 (quick, game-like). Vehicle presets use 9.81/18.

## Vehicles

A vehicle is a dynamic body with a chassis collider and a `vehicle3d` component. Its nose points along +Z, so +X is the driver's left. Each wheel is a ray (no wheel colliders): spring and damper, anti-roll between wheels that share an `axle`, and tyre forces from slip curves, limited by the load on that wheel.

```ts
export default defineScript({
  name: 'Rival car',
  update(me, game) {
    if (!me.state.ready) me.state.ready = game.vehicle3d.attach(me, 'rally');
    const car = game.vehicle3d.state(me);
    game.vehicle3d.drive(me, { throttle: (car?.speed ?? 0) < 15 ? 0.8 : 0, steer: 0.2 });
  },
});
```

`drive` takes `throttle`, `brake`, `handbrake` (0 to 1), `steer` (-1 to 1, positive is the driver's right) and `gear` (-1 reverse, 0 neutral; leave it out for the automatic box). Controls stay until the next call. `state` gives `speed` (m/s), `heading` (degrees, 0 is +Z), `gear`, `rpm`, and per wheel `grounded`, `normalLoad`, `slipRatio`, `slipAngle`, `surface`. Use `heading`, not `ry`, for a car: a tilted rotation is split over `rx`, `ry` and `rz`.

**Player controls:** give the vehicle `bindings` (input action names for `throttle`, `brakeReverse`, `left`, `right`, `handbrake`, `reset`). The same button brakes and then reverses. With `bindings`, player input replaces what a script passes to `drive`.

**Presets:** `rally`, `buggy`, `kart`, `truck`. In the Inspector: *+ Add 3D Component → Vehicle*, then tune steering, brakes, anti-roll, springs, dampers and gearing. Engine torque curve and gear ratios are set from code.

**Grip by surface:** `surfaces` maps a name to `longitudinal` and `lateral` curves (`peakSlip`, `peakGrip`, `slideSlip`, `slideGrip`) and `rollingResistance`. Built in: `default`, `asphalt`, `sand`, `dirt`, `gravel`, `rock`. The name comes from the collider's `surface`, else its mesh material's; terrain uses `physicsSurface`, else its `surface`.

```ts
game.vehicle3d.configure(me, {
  surfaces: { ...surfaces, ice: { longitudinal: { peakSlip: 0.1, peakGrip: 0.25, slideSlip: 0.8, slideGrip: 0.15 }, lateral: { peakSlip: 0.1, peakGrip: 0.2, slideSlip: 0.7, slideGrip: 0.12 }, rollingResistance: 0.01 } },
  engine: { finalDrive: 4.8 },
});
```

**Wheel models:** set each wheel's `node` to the ID of a child of the vehicle (best an empty pivot with the tyre under it). It is moved with the suspension, steered and spun.

## Chase camera

A third-person `camera3d` with `followHeading` stays behind a vehicle. `headingDamping` sets how quickly it comes round, `speedFov` widens the view with speed and `lookAhead` aims further down the road. The Desert Rally starter uses all of them.

## Limits

- No tyre temperature or wear, differential, clutch or aerodynamic balance. Drive torque is split by each wheel's `drive` share.
- Water has no buoyancy or drag.
- Wheels are rays, so a kerb taller than the suspension reaches is met by the chassis.
- `convex`, `trimesh` and `heightfield` colliders are set from code or scene JSON; the Inspector offers the basic shapes.
