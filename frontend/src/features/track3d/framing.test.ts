import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { frameCircuit, mapAxes } from './framing';
import { prepareCentreline, toThree } from './geometry';
import type { CentrelinePoint } from './types';

/** A long thin oval with a hill, so the width and depth fits differ. */
function oval(): CentrelinePoint[] {
  return Array.from({ length: 2000 }, (_, i) => {
    const angle = (i / 2000) * 2 * Math.PI;
    return { x: 300 + 1200 * Math.cos(angle), y: -200 + 300 * Math.sin(angle), z: 20 + 20 * Math.sin(angle), distance_m: i, curvature: 0 };
  });
}

function camera(framing: ReturnType<typeof frameCircuit>, aspect: number) {
  const cam = new PerspectiveCamera(45, aspect, 1, 100000);
  cam.position.set(...framing.position);
  cam.lookAt(new Vector3(...framing.target));
  cam.updateMatrixWorld();
  return cam;
}

const project = (cam: PerspectiveCamera, x: number, y: number, z: number) => new Vector3(...toThree(x, y, z)).project(cam);

describe('mapAxes', () => {
  it('shows track +y up and +x right with no rotation, and +x up after turning 90°', () => {
    expect(mapAxes(0).up).toEqual([0, 1]);
    expect(mapAxes(0).right).toEqual([1, -0]);
    expect(mapAxes(90).up[0]).toBeCloseTo(1, 9);
    expect(mapAxes(90).right[1]).toBeCloseTo(-1, 9);
  });
});

describe('frameCircuit', () => {
  const points = oval();
  const line = prepareCentreline(points, 2000);

  for (const rotation of [0, 37, 90, 212]) {
    for (const aspect of [16 / 9, 1, 0.6]) {
      it(`keeps the whole circuit in view, snugly (rotation ${rotation}°, aspect ${aspect.toFixed(2)})`, () => {
        const framing = frameCircuit(line, rotation, { fovDeg: 45, aspect });
        const cam = camera(framing, aspect);
        let widest = 0;
        for (const point of points) {
          const ndc = project(cam, point.x, point.y, point.z);
          expect(Math.abs(ndc.x)).toBeLessThanOrEqual(1);
          expect(Math.abs(ndc.y)).toBeLessThanOrEqual(1);
          expect(ndc.z).toBeLessThan(1);
          widest = Math.max(widest, Math.abs(ndc.x), Math.abs(ndc.y));
        }
        expect(widest).toBeGreaterThan(0.8);
      });
    }
  }

  it('turns the view like the track map', () => {
    const north = frameCircuit(line, 0, { fovDeg: 45, aspect: 1.5 });
    const cam = camera(north, 1.5);
    const centre = new Vector3(...north.target);
    const [cx, cy] = [centre.x, -centre.z];
    expect(project(cam, cx, cy + 100, 20).y).toBeGreaterThan(0.02);
    expect(Math.abs(project(cam, cx, cy + 100, 20).x)).toBeLessThan(0.01);
    expect(project(cam, cx + 100, cy, 20).x).toBeGreaterThan(0.02);

    const turned = frameCircuit(line, 90, { fovDeg: 45, aspect: 1.5 });
    const turnedCam = camera(turned, 1.5);
    const [tx, ty] = [turned.target[0], -turned.target[2]];
    // Rotated 90° anticlockwise: track +x now points up the screen, and track +y to the left.
    expect(project(turnedCam, tx + 100, ty, 20).y).toBeGreaterThan(0.02);
    expect(project(turnedCam, tx, ty + 100, 20).x).toBeLessThan(-0.02);
  });

  it('looks down from above at the given pitch', () => {
    const framing = frameCircuit(line, 0, { fovDeg: 45, aspect: 1, pitchDeg: 55 });
    const offset = framing.position.map((value, i) => value - framing.target[i]);
    const elevation = Math.atan2(offset[1], Math.hypot(offset[0], offset[2])) * 180 / Math.PI;
    expect(elevation).toBeCloseTo(55, 6);
    expect(framing.distance).toBeCloseTo(Math.hypot(...offset), 6);
  });

  it('falls back to a default view with no points', () => {
    expect(frameCircuit(prepareCentreline([], 0), 0, { fovDeg: 45, aspect: 1 }).target).toEqual([0, 0, 0]);
  });
});
