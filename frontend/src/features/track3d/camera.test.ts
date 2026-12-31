import { describe, expect, it } from 'vitest';
import {
  CAR_LOOK_HEIGHT_M, carLookPoint, CHASE_BACK_M, CHASE_UP_M, chasePose, cornerName, dampFactor, distanceBetween, easeInOut, mixPose,
  emptyPose, SPECTATOR_HEIGHT_M, TRACKSIDE_OFFSET_M, tracksideAvailable, tracksidePose, vec3, vergeDrop,
} from './camera';
import { prepareCentreline } from './geometry';
import { VERGE_DROP_M, VERGE_OUTER_M } from './ranges';
import type { CentrelinePoint, Corner } from './types';

// A counter-clockwise circle of radius 100 m around the origin, starting at (100, 0) heading +y, at 5 m elevation:
// every bend is a left-hander, so its outside is away from the centre.
const RADIUS = 100;
const LENGTH = 2 * Math.PI * RADIUS;
const points: CentrelinePoint[] = Array.from({ length: 315 }, (_, i) => {
  const d = (i / 315) * LENGTH;
  const a = d / RADIUS;
  return { x: RADIUS * Math.cos(a), y: RADIUS * Math.sin(a), z: 5, distance_m: d, curvature: 1 / RADIUS };
});
const line = prepareCentreline(points, LENGTH);
const WIDTH = 12;

const corner = (distance_m: number, side: Corner['side']): Corner => ({ number: 1, letter: '', x: 0, y: 0, z: 5, distance_m, angle_deg: 0, side });
/** Horizontal distance from the circle's centre, in three.js coordinates (x, -z) = track (x, y). */
const fromCentre = (v: { x: number; z: number }) => Math.hypot(v.x, v.z);

describe('vergeDrop', () => {
  it('is flat on the track and slopes to the verge drop at its outer edge', () => {
    expect(vergeDrop(3, WIDTH)).toBe(0);
    expect(vergeDrop(6, WIDTH)).toBe(0);
    expect(vergeDrop(VERGE_OUTER_M, WIDTH)).toBeCloseTo(VERGE_DROP_M, 9);
    expect(vergeDrop(23, WIDTH)).toBeCloseTo(VERGE_DROP_M / 2, 9);
    expect(vergeDrop(80, WIDTH)).toBeCloseTo(VERGE_DROP_M, 9);
  });
});

describe('tracksidePose', () => {
  it('stands 30 m from the centreline on the outside of a left-hander, at spectator height above the grass', () => {
    const pose = tracksidePose(line, corner(LENGTH / 4, 'left'), WIDTH);
    // The corner point is (0, 100) in the track frame: three.js (0, 5, -100). Outside is further from the centre.
    expect(fromCentre(pose.position)).toBeCloseTo(RADIUS + TRACKSIDE_OFFSET_M, 1);
    expect(pose.position.x).toBeCloseTo(0, 1);
    expect(pose.position.z).toBeCloseTo(-(RADIUS + TRACKSIDE_OFFSET_M), 1);
    expect(pose.position.y).toBeCloseTo(5 - vergeDrop(TRACKSIDE_OFFSET_M, WIDTH) + SPECTATOR_HEIGHT_M, 6);
    expect(pose.position.y - 5).toBeGreaterThan(1.5);
    expect(pose.position.y - 5).toBeLessThan(3.5);
    // It looks at the corner until a car is followed.
    expect(pose.target.x).toBeCloseTo(0, 1);
    expect(pose.target.z).toBeCloseTo(-RADIUS, 1);
    expect(pose.target.y).toBeCloseTo(5 + CAR_LOOK_HEIGHT_M, 6);
  });

  it('stands on the other side for a right-hander', () => {
    const pose = tracksidePose(line, corner(LENGTH / 4, 'right'), WIDTH);
    expect(fromCentre(pose.position)).toBeCloseTo(RADIUS - TRACKSIDE_OFFSET_M, 1);
  });

  it('stays within the spectator distance of the track', () => {
    const pose = tracksidePose(line, corner(1.234, 'left'), WIDTH);
    const distance = distanceBetween({ ...pose.position, y: 0 }, { ...pose.target, y: 0 });
    expect(distance).toBeGreaterThanOrEqual(25);
    expect(distance).toBeLessThanOrEqual(40);
  });
});

describe('chasePose', () => {
  it('sits 12 m behind the car along the track and 3.5 m up, looking ahead of it', () => {
    const d = LENGTH / 4;
    const pose = chasePose(line, d);
    const behind = carLookPoint(line, d - CHASE_BACK_M);
    expect(pose.position.x).toBeCloseTo(behind.x, 6);
    expect(pose.position.z).toBeCloseTo(behind.z, 6);
    expect(pose.position.y).toBeCloseTo(5 + CHASE_UP_M, 6);
    // Over the road, and the car is between the camera and the point it looks at.
    expect(fromCentre(pose.position)).toBeCloseTo(RADIUS, 0);
    const car = carLookPoint(line, d);
    expect(distanceBetween(pose.position, pose.target)).toBeGreaterThan(distanceBetween(pose.position, car));
  });

  it('wraps across the start/finish line', () => {
    const pose = chasePose(line, 3);
    const behind = carLookPoint(line, LENGTH - 9);
    expect(pose.position.x).toBeCloseTo(behind.x, 6);
    expect(pose.position.z).toBeCloseTo(behind.z, 6);
  });
});

describe('smoothing and transitions', () => {
  it('damps more of the way with a longer step, never past the goal', () => {
    expect(dampFactor(6, 0)).toBe(0);
    expect(dampFactor(6, 1 / 60)).toBeGreaterThan(0);
    expect(dampFactor(6, 0.1)).toBeGreaterThan(dampFactor(6, 1 / 60));
    expect(dampFactor(6, 100)).toBeLessThanOrEqual(1);
    expect(dampFactor(6, -1)).toBe(0);
  });

  it('eases from 0 to 1 and holds outside', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(0.5)).toBe(0.5);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(1.4)).toBe(1);
    expect(easeInOut(-1)).toBe(0);
  });

  it('blends poses', () => {
    const from = { position: vec3(0, 0, 0), target: vec3(10, 0, 0) };
    const to = { position: vec3(10, 20, 0), target: vec3(10, 0, 10) };
    const out = mixPose(from, to, 0.5, emptyPose());
    expect(out).toEqual({ position: vec3(5, 10, 0), target: vec3(10, 0, 5) });
  });
});

describe('names and availability', () => {
  it('names corners for the corner select', () => {
    expect(cornerName({ number: 1, letter: '' })).toBe('Turn 1');
    expect(cornerName({ number: 4, letter: 'a' })).toBe('Turn 4a');
  });

  it('offers trackside only when the track has corners', () => {
    expect(tracksideAvailable([])).toBe(false);
    expect(tracksideAvailable([corner(10, 'left')])).toBe(true);
  });
});
