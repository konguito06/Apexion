import { afterEach, describe, expect, it } from 'vitest';
import { Box3, Color, Mesh, Vector3 } from 'three';
import { buildStandInCar, createStandInParts, disposeStandInParts, OVERLAP_OPACITY, poseWheels, setCarOverlapped, type StandInParts } from './standInCar';
import { WHEEL_RADIUS_M } from './wheels';

let parts: StandInParts | null = null;
afterEach(() => { if (parts) disposeStandInParts(parts); parts = null; });

function car(color = '#ff8000') {
  parts = createStandInParts();
  const body = buildStandInCar(parts, color);
  body.object.updateMatrixWorld(true);
  return body;
}

describe('stand-in car', () => {
  it('is about the size of a modern car, facing +x with its wheels on the ground', () => {
    const size = new Box3().setFromObject(car().object).getSize(new Vector3());
    expect(size.x).toBeGreaterThan(5.4);
    expect(size.x).toBeLessThan(5.8);
    expect(size.z).toBeGreaterThan(1.9);
    expect(size.z).toBeLessThanOrEqual(2.0);
    expect(size.y).toBeLessThan(1.2);
    expect(new Box3().setFromObject(car().object).min.y).toBeCloseTo(0, 6);
  });

  it('has four open wheels that spin, the front two steering', () => {
    const body = car();
    expect(body.spin).toHaveLength(4);
    expect(body.steer).toHaveLength(2);
    const hubs = body.spin.map(wheel => wheel.getWorldPosition(new Vector3()));
    hubs.forEach(hub => expect(hub.y).toBeCloseTo(WHEEL_RADIUS_M, 6));
    // Its tyres are a real 720 mm tyre, and spin rolls on that radius.
    expect(body.wheelRadius).toBe(WHEEL_RADIUS_M);
    expect(hubs.filter(hub => hub.x > 0)).toHaveLength(2); // front axle ahead of the middle
    // Wheels stand outside the bodywork beside them: the open-wheel look.
    expect(Math.min(...hubs.map(hub => Math.abs(hub.z)))).toBeGreaterThan(0.7);
    // The steering pivots hold the front spinning wheels.
    body.steer.forEach(pivot => expect(body.spin.some(wheel => wheel.parent === pivot)).toBe(true));
  });

  it('is painted in its colour with materials of its own', () => {
    const first = car('#ff8000');
    const second = buildStandInCar(parts!, '#3671c6');
    const paint = first.materials.find(material => material.name === 'paint')!;
    expect(paint.color.equals(new Color('#ff8000'))).toBe(true);
    expect(second.materials.some(material => first.materials.includes(material))).toBe(false);
    const meshes: Mesh[] = [];
    first.object.traverse(child => { if (child instanceof Mesh) meshes.push(child); });
    expect(meshes.every(mesh => mesh.castShadow)).toBe(true);
    expect(meshes.some(mesh => mesh.material === paint)).toBe(true);
  });

  it('rolls its wheels forward and steers the front ones left for positive angles', () => {
    const body = car();
    poseWheels(body, 0.3, 0.2);
    body.object.updateMatrixWorld(true);
    // The top of each wheel moves forward (+x) as the car rolls forward.
    for (const wheel of body.spin) {
      const top = wheel.localToWorld(new Vector3(0, WHEEL_RADIUS_M, 0));
      const hub = wheel.getWorldPosition(new Vector3());
      expect(top.x - hub.x).toBeGreaterThan(0);
    }
    // Front wheels point left of +x (towards -z in three.js); the rear ones don't steer.
    for (const pivot of body.steer) expect(new Vector3(1, 0, 0).applyQuaternion(pivot.quaternion).z).toBeLessThan(0);
    const rear = body.spin.filter(wheel => !body.steer.includes(wheel.parent!));
    expect(rear).toHaveLength(2);
    rear.forEach(wheel => expect(wheel.parent!.rotation.y).toBe(0));
  });

  it('turns semi-transparent while overlapping and back', () => {
    const body = car();
    setCarOverlapped(body, true);
    body.materials.forEach(material => expect(material).toMatchObject({ transparent: true, opacity: OVERLAP_OPACITY, depthWrite: false }));
    setCarOverlapped(body, false);
    body.materials.forEach(material => expect(material).toMatchObject({ transparent: false, opacity: 1, depthWrite: true }));
  });
});
