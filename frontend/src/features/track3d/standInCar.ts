// A simple open-wheel car built from primitives: the car drawn while the realistic model (carModel.ts) loads, if it
// fails to load and on phones. Imported only by the 3D scene.
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, SphereGeometry, TorusGeometry, type BufferGeometry, type Material, type Object3D } from 'three';
import { WHEEL_RADIUS_M } from './wheels';

/**
 * What the scene needs from any car body, stand-in or model. The body faces +x with its wheels on y = 0 and its
 * middle at the origin; the scene places and turns it.
 */
export type CarBody = {
  object: Object3D;
  /** One pivot per wheel at its hub, rolling forward as its rotation about local z decreases. */
  spin: Object3D[];
  /** The front wheels' pivots, turning left as their rotation about local y increases. */
  steer: Object3D[];
  /** The radius the tyres roll on (axle height above the ground), in metres, which turns speed into wheel spin. */
  wheelRadius: number;
  /** This car's own materials (none are shared between cars), so one car can turn semi-transparent alone. */
  materials: MeshStandardMaterial[];
  /** Frees this car's own resources (its materials), not the geometry shared between cars. */
  dispose(): void;
};

// Dimensions of a modern car, roughly: 5.6 m long, 2.0 m wide, 3.6 m wheelbase, 0.36 m tyre radius.
const FRONT_AXLE_X = 1.75;
const REAR_AXLE_X = -1.85;
const FRONT_TYRE_WIDTH = 0.3;
const REAR_TYRE_WIDTH = 0.4;
const FRONT_TRACK_Z = 0.8;
const REAR_TRACK_Z = 0.78;

type Part = { geometry: BufferGeometry; material: 'paint' | 'carbon'; position: [number, number, number] };

/** Geometry shared by every stand-in car in the scene. Dispose it with `disposeStandInParts` when the scene closes. */
export type StandInParts = {
  body: Part[];
  wheels: { front: BufferGeometry[]; rear: BufferGeometry[] };
};

/** A frustum along +x (narrow end forward when `forward`), from a cylinder: for the nose and the engine cover. */
function taper(narrow: number, wide: number, length: number, forward: boolean, sides = 12, squash: [number, number] = [1, 1]) {
  const geometry = new CylinderGeometry(narrow, wide, length, sides);
  if (sides === 4) geometry.rotateY(Math.PI / 4);
  geometry.rotateZ(forward ? -Math.PI / 2 : Math.PI / 2);
  geometry.scale(1, squash[0], squash[1]);
  return geometry;
}

/** The halo: a half ring in front of the driver, lying flat. */
function halo() {
  const geometry = new TorusGeometry(0.32, 0.035, 6, 16, Math.PI);
  geometry.rotateX(Math.PI / 2);
  geometry.rotateY(Math.PI / 2);
  return geometry;
}

/** A wheel's tyre, rim and a dark bar across the rim so the spin shows, with the axle along z. */
function wheelGeometries(width: number): BufferGeometry[] {
  const tyre = new CylinderGeometry(WHEEL_RADIUS_M, WHEEL_RADIUS_M, width, 24);
  const rim = new CylinderGeometry(0.23, 0.23, width + 0.01, 16);
  tyre.rotateX(Math.PI / 2);
  rim.rotateX(Math.PI / 2);
  // Across the rim face, through both sides of the wheel.
  const bar = new BoxGeometry(0.42, 0.05, width + 0.02);
  return [tyre, rim, bar];
}

export function createStandInParts(): StandInParts {
  const box = (x: number, y: number, z: number) => new BoxGeometry(x, y, z);
  const body: Part[] = [
    { geometry: box(3.5, 0.04, 1.4), material: 'carbon', position: [-0.15, 0.07, 0] }, // floor
    { geometry: box(1.9, 0.5, 0.7), material: 'paint', position: [0.25, 0.42, 0] }, // chassis
    { geometry: taper(0.07, 0.25, 1.5, true, 12, [0.75, 1.3]), material: 'paint', position: [1.95, 0.34, 0] }, // nose
    { geometry: box(1.6, 0.42, 0.42), material: 'paint', position: [-0.35, 0.33, 0.55] }, // sidepods
    { geometry: box(1.6, 0.42, 0.42), material: 'paint', position: [-0.35, 0.33, -0.55] },
    { geometry: taper(0.14, 0.32, 1.8, false, 4, [0.85, 1]), material: 'paint', position: [-1.4, 0.48, 0] }, // engine cover
    { geometry: box(0.35, 0.3, 0.3), material: 'paint', position: [-0.6, 0.88, 0] }, // airbox
    { geometry: new SphereGeometry(0.14, 12, 8), material: 'carbon', position: [-0.3, 0.8, 0] }, // helmet
    { geometry: halo(), material: 'carbon', position: [-0.1, 0.8, 0] },
    { geometry: box(0.05, 0.22, 0.05), material: 'carbon', position: [0.2, 0.68, 0] }, // halo pillar
    { geometry: box(0.45, 0.04, 1.9), material: 'carbon', position: [2.55, 0.12, 0] }, // front wing
    { geometry: box(0.5, 0.22, 0.03), material: 'paint', position: [2.55, 0.18, 0.95] }, // front wing endplates
    { geometry: box(0.5, 0.22, 0.03), material: 'paint', position: [2.55, 0.18, -0.95] },
    { geometry: box(0.4, 0.05, 0.95), material: 'paint', position: [-2.6, 0.92, 0] }, // rear wing
    { geometry: box(0.6, 0.5, 0.03), material: 'carbon', position: [-2.55, 0.75, 0.48] }, // rear wing endplates
    { geometry: box(0.6, 0.5, 0.03), material: 'carbon', position: [-2.55, 0.75, -0.48] },
    { geometry: box(0.08, 0.45, 0.06), material: 'carbon', position: [-2.4, 0.62, 0] }, // rear wing pillar
    { geometry: box(0.06, 0.03, 0.66), material: 'carbon', position: [FRONT_AXLE_X, 0.38, 0.42] }, // suspension arms
    { geometry: box(0.06, 0.03, 0.66), material: 'carbon', position: [FRONT_AXLE_X, 0.38, -0.42] },
    { geometry: box(0.06, 0.03, 0.62), material: 'carbon', position: [REAR_AXLE_X, 0.38, 0.4] },
    { geometry: box(0.06, 0.03, 0.62), material: 'carbon', position: [REAR_AXLE_X, 0.38, -0.4] },
  ];
  return { body, wheels: { front: wheelGeometries(FRONT_TYRE_WIDTH), rear: wheelGeometries(REAR_TYRE_WIDTH) } };
}

export function disposeStandInParts(parts: StandInParts): void {
  for (const part of parts.body) part.geometry.dispose();
  for (const geometry of [...parts.wheels.front, ...parts.wheels.rear]) geometry.dispose();
}

/** A stand-in car painted `color`. Its materials are its own; its geometry is the shared `parts`. */
export function buildStandInCar(parts: StandInParts, color: string, castShadow = true): CarBody {
  const paint = new MeshStandardMaterial({ name: 'paint', color, roughness: 0.35, metalness: 0.15 });
  const carbon = new MeshStandardMaterial({ name: 'carbon', color: '#1c1d21', roughness: 0.55, metalness: 0.1 });
  const tyre = new MeshStandardMaterial({ name: 'tyre', color: '#141414', roughness: 0.92, metalness: 0 });
  const rim = new MeshStandardMaterial({ name: 'rim', color: '#9b9ea4', roughness: 0.35, metalness: 0.6 });
  const materials = [paint, carbon, tyre, rim];
  const mesh = (geometry: BufferGeometry, material: Material) => {
    const result = new Mesh(geometry, material);
    result.castShadow = castShadow;
    return result;
  };

  const object = new Group();
  object.name = 'stand-in-car';
  for (const part of parts.body) {
    const piece = mesh(part.geometry, part.material === 'paint' ? paint : carbon);
    piece.position.set(...part.position);
    object.add(piece);
  }

  const spin: Object3D[] = [];
  const steer: Object3D[] = [];
  const wheel = (x: number, z: number, front: boolean) => {
    const hub = new Group();
    hub.position.set(x, WHEEL_RADIUS_M, z);
    const roll = new Group();
    const [tyreGeometry, rimGeometry, barGeometry] = front ? parts.wheels.front : parts.wheels.rear;
    roll.add(mesh(tyreGeometry, tyre), mesh(rimGeometry, rim), mesh(barGeometry, carbon));
    hub.add(roll);
    object.add(hub);
    spin.push(roll);
    if (front) steer.push(hub);
  };
  wheel(FRONT_AXLE_X, FRONT_TRACK_Z, true);
  wheel(FRONT_AXLE_X, -FRONT_TRACK_Z, true);
  wheel(REAR_AXLE_X, REAR_TRACK_Z, false);
  wheel(REAR_AXLE_X, -REAR_TRACK_Z, false);

  return { object, spin, steer, wheelRadius: WHEEL_RADIUS_M, materials, dispose: () => materials.forEach(material => material.dispose()) };
}

/** Rolls every wheel to `rollAngle` and turns the front wheels by `steerAngle` (radians, positive left; see CarBody). */
export function poseWheels(body: Pick<CarBody, 'spin' | 'steer'>, rollAngle: number, steerAngle: number): void {
  for (const wheel of body.spin) wheel.rotation.z = -rollAngle;
  for (const pivot of body.steer) pivot.rotation.y = steerAngle;
}

/** Opacity of a car while another is within 6 m of it. */
export const OVERLAP_OPACITY = 0.45;

/** Semi-transparent while another car is within 6 m (design D9), opaque otherwise. Only call it when the state changes. */
export function setCarOverlapped(body: Pick<CarBody, 'materials'>, overlapped: boolean): void {
  for (const material of body.materials) {
    material.transparent = overlapped;
    material.opacity = overlapped ? OVERLAP_OPACITY : 1;
    // Without depth writes, the hidden parts of each car stay visible through the other.
    material.depthWrite = !overlapped;
    material.needsUpdate = true;
  }
}
