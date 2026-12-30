import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  buildTerrainMesh3D, C3D, loadScene, raycast3D, sampleTerrainHeight3D, Simulation, stepPhysics3D, TICK_DT, vehicleState3D, World, type Vehicle3D,
} from '@tilewright/runtime';
import { desertRally } from './desert-rally';

describe('Desert Rally ground', () => {
  it('holds the rally car where its tyres touch the drawn sand and stays steady at rest', () => {
    const { scene } = desertRally.build('x');
    const sim = new Simulation();
    loadScene(sim, scene);
    const car = sim.world.withTag('player')[0]!;
    for (let i = 0; i < 240; i++) stepPhysics3D({ world: sim.world, map: sim.map, terrain: sim.runtime.terrain3d, compat: { authoredGround3D: true } }, TICK_DT);
    const mesh = buildTerrainMesh3D(sim.runtime.terrain3d!);
    mesh.updateMatrixWorld(true);
    const t = car.require<{ x: number; y: number; z: number; rx: number; ry: number; rz: number }>(C3D.Transform3D);
    const pose = new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.y, t.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(...([t.rx, t.ry, t.rz].map(THREE.MathUtils.degToRad) as [number, number, number]))), new THREE.Vector3(1, 1, 1));
    const wheels = vehicleState3D(car)!.wheels;
    const wheelNodes: unknown[] = [];
    car.require<Vehicle3D>(C3D.Vehicle3D).wheels.forEach((w, i) => {
      wheelNodes.push(w.node);
      const tyre = new THREE.Vector3(w.connection.x, w.connection.y - wheels[i]!.suspensionLength, w.connection.z).applyMatrix4(pose);
      const ground = new THREE.Raycaster(new THREE.Vector3(tyre.x, 100, tyre.z), new THREE.Vector3(0, -1, 0)).intersectObject(mesh)[0]!.point.y;
      expect(Math.abs(tyre.y - w.radius - ground)).toBeLessThan(0.05);
    });
    expect(wheelNodes.sort()).toEqual(['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']);
    // After settling, parked car does not shake or drift.
    const rest = { x: t.x, y: t.y, z: t.z };
    let maxDy = 0;
    for (let i = 0; i < 120; i++) {
      stepPhysics3D({ world: sim.world, map: sim.map, terrain: sim.runtime.terrain3d, compat: { authoredGround3D: true } }, TICK_DT);
      maxDy = Math.max(maxDy, Math.abs(t.y - rest.y));
    }
    expect(maxDy).toBeLessThan(0.001);
    expect(Math.hypot(t.x - rest.x, t.z - rest.z)).toBeLessThan(0.005);
  });

  it('is solid exactly where it is drawn, and samples there too', () => {
    const terrain = desertRally.build('x').scene.env3d!.terrain!;
    const mesh = buildTerrainMesh3D(terrain);
    mesh.updateMatrixWorld(true);
    const down = new THREE.Vector3(0, -1, 0);
    const world = new World();
    const ray = new THREE.Raycaster();
    let solid = 0;
    let sampled = 0;
    // an uneven step, so points fall all over the cells, both triangles of each
    for (let z = 0.13; z < 64; z += 0.71) {
      for (let x = 0.29; x < 64; x += 0.67) {
        ray.set(new THREE.Vector3(x, 100, z), down);
        const drawn = ray.intersectObject(mesh)[0]!.point.y;
        const hit = raycast3D({ world, terrain }, { x, y: 100, z }, down, { maxDistance: 200 })!;
        solid = Math.max(solid, Math.abs(hit.point.y - drawn));
        sampled = Math.max(sampled, Math.abs(sampleTerrainHeight3D(x, z, terrain)! - drawn));
      }
    }
    expect(solid).toBeLessThan(0.001);
    expect(sampled).toBeLessThan(0.001);
  });
});
