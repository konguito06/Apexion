// Initial camera framing: the whole circuit in view, turned like the usual track map. Pure maths, no three.js.
import { toThree } from './geometry';

type Vec3 = [number, number, number];
type Points = { count: number; x: ArrayLike<number>; y: ArrayLike<number>; z: ArrayLike<number> };

export type FramingOptions = {
  /** Vertical field of view in degrees. */
  fovDeg: number;
  /** Viewport width / height. */
  aspect: number;
  /** Camera elevation above the horizon, in degrees: 90 would look straight down. */
  pitchDeg?: number;
  /** Extra room around the circuit (1 = touching the edges). */
  margin?: number;
};

export type Framing = { position: Vec3; target: Vec3; distance: number };

/** Looking down at this angle keeps the map orientation readable while showing elevation. */
export const DEFAULT_PITCH_DEG = 55;
const DEFAULT_MARGIN = 1.1;
/** Points used for the fit; a 1 m centreline has thousands, a few hundred are plenty for a bound. */
const MAX_FIT_POINTS = 1500;
const MIN_DISTANCE = 50;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalise = (v: Vec3): Vec3 => { const n = Math.hypot(...v) || 1; return [v[0] / n, v[1] / n, v[2] / n]; };
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * Screen directions of the usual track map, in the track frame. MultiViewer's `rotation_deg` turns the circuit
 * counter-clockwise on the map (as in FastF1's corner-annotation example), so the track direction shown pointing up
 * is the map's up turned clockwise by that angle.
 */
export function mapAxes(rotationDeg: number) {
  const theta = (rotationDeg * Math.PI) / 180;
  return { up: [Math.sin(theta), Math.cos(theta)] as [number, number], right: [Math.cos(theta), -Math.sin(theta)] as [number, number] };
}

/**
 * Camera position and orbit target (three.js coordinates) that show every point, with the map's up pointing into the
 * screen. The camera keeps three.js's y-up, which OrbitControls needs, and is placed on the map's "down" side.
 *
 * The distance is exact for a perspective camera: in camera space a point at (a, b) across and (dist − c) deep is in
 * view when |a| ≤ (dist − c)·tan(hfov/2) and |b| ≤ (dist − c)·tan(vfov/2).
 */
export function frameCircuit(points: Points, rotationDeg: number, options: FramingOptions): Framing {
  const pitch = ((options.pitchDeg ?? DEFAULT_PITCH_DEG) * Math.PI) / 180;
  const margin = options.margin ?? DEFAULT_MARGIN;
  const { up, right } = mapAxes(rotationDeg);
  const step = Math.max(1, Math.ceil(points.count / MAX_FIT_POINTS));

  // Centre of the circuit's box in map axes, and its middle height.
  let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < points.count; i += step) {
    const a = points.x[i] * right[0] + points.y[i] * right[1];
    const b = points.x[i] * up[0] + points.y[i] * up[1];
    minA = Math.min(minA, a); maxA = Math.max(maxA, a); minB = Math.min(minB, b); maxB = Math.max(maxB, b);
    minZ = Math.min(minZ, points.z[i]); maxZ = Math.max(maxZ, points.z[i]);
  }
  if (!Number.isFinite(minA)) return { position: [0, MIN_DISTANCE, MIN_DISTANCE], target: [0, 0, 0], distance: MIN_DISTANCE };
  const ca = (minA + maxA) / 2, cb = (minB + maxB) / 2;
  const target = toThree(ca * right[0] + cb * up[0], ca * right[1] + cb * up[1], (minZ + maxZ) / 2);

  // From the target towards the camera: back along the map's up, and raised by the pitch.
  const back = normalise(toThree(-up[0] * Math.cos(pitch), -up[1] * Math.cos(pitch), Math.sin(pitch)));
  const screenRight = normalise(cross([0, 1, 0], back));
  const screenUp = cross(back, screenRight);
  const tanV = Math.tan(((options.fovDeg * Math.PI) / 180) / 2);
  const tanH = tanV * Math.max(options.aspect, 1e-3);

  let distance = MIN_DISTANCE;
  for (let i = 0; i < points.count; i += step) {
    const p = toThree(points.x[i], points.y[i], points.z[i]);
    const q: Vec3 = [p[0] - target[0], p[1] - target[1], p[2] - target[2]];
    const c = dot(q, back);
    distance = Math.max(distance, c + (Math.abs(dot(q, screenRight)) * margin) / tanH, c + (Math.abs(dot(q, screenUp)) * margin) / tanV);
  }
  const position: Vec3 = [target[0] + back[0] * distance, target[1] + back[1] * distance, target[2] + back[2] * distance];
  return { position, target, distance };
}
