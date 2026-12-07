import { describe, expect, it } from 'vitest';
import { sceneRanges, targetBounds, targetCorrection } from './ranges';
import type { CircuitExtent } from './geometry';

const extent = (radius: number, minZ = 0): CircuitExtent => ({ centreX: 0, centreY: 0, radius, minZ, maxZ: minZ + 50, span: Math.max(2 * radius, 400) });

describe('sceneRanges', () => {
  for (const radius of [100, 1200, 3500]) {
    it(`keeps the scene consistent for a circuit ${2 * radius} m across`, () => {
      const ranges = sceneRanges(extent(radius));
      // The furthest the camera gets from the circuit's centre: its own orbit distance plus the target's offset.
      const cameraReach = ranges.maxDistance + radius;
      expect(cameraReach).toBeLessThan(ranges.skyDistance);
      // The sky box's far corner, seen from the furthest camera, is inside the far plane.
      expect(cameraReach + Math.sqrt(3) * ranges.skyDistance).toBeLessThan(ranges.far);
      // The ground's edge is beyond the fog at the furthest zoom, so the seam never shows.
      expect(ranges.groundSize / 2 - cameraReach).toBeGreaterThanOrEqual(ranges.fogFar);
      expect(Math.SQRT2 * ranges.groundSize / 2 + cameraReach).toBeLessThan(ranges.far);
      // The whole circuit at the initial framing distance (about one span) is in front of the fog.
      expect(ranges.fogNear).toBeGreaterThan(Math.max(2 * radius, 400));
      expect(ranges.maxPolarAngle).toBeLessThan(Math.PI / 2);
    });
  }

  it('puts the ground 1 m below the lowest point', () => {
    expect(sceneRanges(extent(500, 3)).groundY).toBe(2);
  });
});

describe('targetCorrection', () => {
  const bounds = targetBounds({ centreX: 100, centreY: 50, radius: 300, minZ: 0, maxZ: 20, span: 600 });
  const out = { x: 0, y: 0, z: 0 };

  it('leaves a target over the circuit alone', () => {
    expect(targetCorrection({ x: 150, y: 5, z: -60 }, bounds, out)).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('pulls a target panned too far back to the edge of the allowed disc', () => {
    // Centre in three.js is (100, -50); 1000 m out along +x is 500 m beyond the 500 m limit.
    const correction = targetCorrection({ x: 1100, y: 5, z: -50 }, bounds, out);
    expect(correction.x).toBeCloseTo(-500, 9);
    expect(correction.z).toBeCloseTo(0, 9);
    expect(correction).toBe(out);
  });

  it('keeps the target between the ground and a little above the highest point', () => {
    expect(targetCorrection({ x: 100, y: -30, z: -50 }, bounds, out).y).toBe(29);
    expect(targetCorrection({ x: 100, y: 500, z: -50 }, bounds, out).y).toBe(-430);
  });
});
