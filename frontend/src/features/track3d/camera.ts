// Spectator cameras (design D12, track-3d-viewer spec "Spectator cameras"): where the trackside and chase cameras
// stand and look, as pure maths in three.js coordinates. No three.js and no React, so the section can import the
// types and names without the 3D chunk, and the positions are tested directly.
import { cornerLabel, emptySample, sampleCentreline, type Centreline, type CentrelineSample } from './geometry';
import { VERGE_DROP_M, VERGE_OUTER_M } from './ranges';
import type { Corner } from './types';

export type CameraMode = 'orbit' | 'trackside' | 'chase';

/** What the section asks the scene to show: the camera, the corner for trackside, and the car to follow. */
export type CameraChoice = { mode: CameraMode; corner: Corner | null; carKey: string | null };

export const CAMERA_MODES: { mode: CameraMode; label: string }[] = [
  { mode: 'orbit', label: 'Orbit' },
  { mode: 'trackside', label: 'Trackside' },
  { mode: 'chase', label: 'Chase' },
];

/** The trackside camera stands this far from the centreline, on the outside of the bend (spectator distance). */
export const TRACKSIDE_OFFSET_M = 30;
/** Eye height above the grass, like a spectator standing at the fence. */
export const SPECTATOR_HEIGHT_M = 2.5;
/** The chase camera sits this far behind the car along the track, and this high above it. */
export const CHASE_BACK_M = 12;
export const CHASE_UP_M = 3.5;
/** The chase camera looks at the track this far ahead of the car. */
export const CHASE_LOOK_AHEAD_M = 10;
/** Cameras look at this height above the centreline: about the middle of the car. */
export const CAR_LOOK_HEIGHT_M = 0.8;
/** Camera changes animate over this long, unless the user prefers reduced motion. */
export const TRANSITION_S = 0.8;
/** How quickly the following cameras catch up with the car's movement, per second (exponential smoothing). */
export const FOLLOW_RATE = 6;

export type Vec3 = { x: number; y: number; z: number };
export type CameraPose = { position: Vec3; target: Vec3 };

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const emptyPose = (): CameraPose => ({ position: vec3(), target: vec3() });

/** "Turn 1", "Turn 4a". */
export const cornerName = (corner: Pick<Corner, 'number' | 'letter'>) => `Turn ${cornerLabel(corner)}`;

/** A track-frame point (z up) into three.js coordinates (y up), as `toThree`, written into `out`. */
function setThree(out: Vec3, x: number, y: number, z: number): Vec3 {
  out.x = x; out.y = z; out.z = -y;
  return out;
}

/** How far the verge has dropped below the track at a lateral distance from the centreline (it slopes linearly). */
export function vergeDrop(offsetM: number, widthM: number): number {
  const edge = widthM / 2;
  if (offsetM <= edge) return 0;
  return VERGE_DROP_M * Math.min((offsetM - edge) / (VERGE_OUTER_M - edge), 1);
}

const scratch: CentrelineSample = emptySample();

/**
 * The trackside camera at a corner: 30 m from the centreline on the outside of the bend (away from the corner's
 * `side`), at spectator height above the verge, looking at the corner. The follow target is replaced by the car.
 */
export function tracksidePose(line: Centreline, corner: Pick<Corner, 'distance_m' | 'side'>, widthM: number, out: CameraPose = emptyPose()): CameraPose {
  const at = sampleCentreline(line, corner.distance_m, scratch);
  // Left of travel is (-ty, tx); a left-hand bend's outside is to the right.
  const outward = corner.side === 'left' ? -1 : 1;
  const nx = -at.ty * outward, ny = at.tx * outward;
  const height = at.z - vergeDrop(TRACKSIDE_OFFSET_M, widthM) + SPECTATOR_HEIGHT_M;
  setThree(out.position, at.x + nx * TRACKSIDE_OFFSET_M, at.y + ny * TRACKSIDE_OFFSET_M, height);
  setThree(out.target, at.x, at.y, at.z + CAR_LOOK_HEIGHT_M);
  return out;
}

/** The point the cameras look at for a car at `distance` along the lap. */
export function carLookPoint(line: Centreline, distance: number, out: Vec3 = vec3()): Vec3 {
  const at = sampleCentreline(line, distance, scratch);
  return setThree(out, at.x, at.y, at.z + CAR_LOOK_HEIGHT_M);
}

/**
 * The chase camera for a car at `distance`: 12 m behind it along the track and 3.5 m up, looking 10 m ahead of it.
 * Measured along the track rather than along the car's heading, so the camera stays over the road through bends.
 */
export function chasePose(line: Centreline, distance: number, out: CameraPose = emptyPose()): CameraPose {
  const behind = sampleCentreline(line, distance - CHASE_BACK_M, scratch);
  setThree(out.position, behind.x, behind.y, behind.z + CHASE_UP_M);
  const ahead = sampleCentreline(line, distance + CHASE_LOOK_AHEAD_M, scratch);
  setThree(out.target, ahead.x, ahead.y, ahead.z + CAR_LOOK_HEIGHT_M);
  return out;
}

/** The share of the remaining distance exponential smoothing covers in `dt` seconds. */
export const dampFactor = (rate: number, dt: number) => 1 - Math.exp(-rate * Math.max(dt, 0));

/** Smoothstep easing for camera transitions: starts and ends gently. */
export function easeInOut(s: number): number {
  const t = Math.min(Math.max(s, 0), 1);
  return t * t * (3 - 2 * t);
}

/** `a + (b − a) · f`, written into `out` (which may be `a`). */
export function mixVec(a: Vec3, b: Vec3, f: number, out: Vec3): Vec3 {
  out.x = a.x + (b.x - a.x) * f;
  out.y = a.y + (b.y - a.y) * f;
  out.z = a.z + (b.z - a.z) * f;
  return out;
}

export const copyVec = (from: Vec3, out: Vec3): Vec3 => { out.x = from.x; out.y = from.y; out.z = from.z; return out; };

export const distanceBetween = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Blends two poses for a transition, written into `out`. */
export function mixPose(from: CameraPose, to: CameraPose, f: number, out: CameraPose): CameraPose {
  mixVec(from.position, to.position, f, out.position);
  mixVec(from.target, to.target, f, out.target);
  return out;
}

/** The corners the trackside camera can stand at; trackside is offered only when there is at least one. */
export const tracksideAvailable = (corners: readonly Corner[]) => corners.length > 0;
