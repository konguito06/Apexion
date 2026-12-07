import { describe, expect, it } from 'vitest';
import {
  buildRibbon, circuitExtent, cornerLabel, cornerLabelPosition, limitOffset, mergeRibbons, prepareCentreline, ribbonStations, sampleCentreline, toThree,
  type RibbonData,
} from './geometry';
import { trackFixture } from './fixtures';
import type { CentrelinePoint, Corner } from './types';

/** A closed circle, anticlockwise (left-hand bend) from (radius, 0), one point about every `step` metres. */
function circle(radius: number, step = 1, z: (angle: number) => number = () => 0): { points: CentrelinePoint[]; length: number } {
  const length = 2 * Math.PI * radius;
  const count = Math.round(length / step);
  const points = Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * 2 * Math.PI;
    return { x: radius * Math.cos(angle), y: radius * Math.sin(angle), z: z(angle), distance_m: (i / count) * length, curvature: 1 / radius };
  });
  return { points, length };
}

const vertex = (data: RibbonData, index: number) => Array.from(data.positions.slice(index * 3, index * 3 + 3));

/** Normal of each triangle, from its winding (three.js coordinates). */
function faceNormals(data: RibbonData): Array<[number, number, number]> {
  const normals: Array<[number, number, number]> = [];
  for (let t = 0; t < data.indices.length; t += 3) {
    const [a, b, c] = [vertex(data, data.indices[t]), vertex(data, data.indices[t + 1]), vertex(data, data.indices[t + 2])];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    normals.push([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
  }
  return normals;
}

describe('coordinate mapping', () => {
  it('maps the z-up track frame to three.js y-up as (x, z, -y)', () => {
    expect(toThree(1, 2, 3)).toEqual([1, 3, -2]);
  });
});

describe('prepareCentreline', () => {
  it('keeps length_m and derives unit tangents in the direction of travel', () => {
    const { points, length } = circle(100);
    const line = prepareCentreline(points, length);
    expect(line.count).toBe(points.length);
    expect(line.length).toBeCloseTo(length, 6);
    // Anticlockwise from (100, 0): heading +y.
    expect(line.tx[0]).toBeCloseTo(0, 3);
    expect(line.ty[0]).toBeCloseTo(1, 3);
    expect(Math.hypot(line.tx[50], line.ty[50])).toBeCloseTo(1, 9);
  });

  it('measures the closing segment when length_m does not reach past the last point', () => {
    const { points } = circle(100);
    const line = prepareCentreline(points, 0);
    expect(line.length).toBeCloseTo(points[points.length - 1].distance_m + Math.hypot(points[0].x - points.at(-1)!.x, points[0].y - points.at(-1)!.y), 6);
  });

  it('limits inside offsets to a fraction of the bend radius', () => {
    const { points, length } = circle(10);
    const line = prepareCentreline(points, length);
    expect(line.insideLimit[0]).toBeCloseTo(8, 6);
  });
});

describe('sampleCentreline', () => {
  const { points, length } = circle(100);
  const line = prepareCentreline(points, length);

  it('interpolates between points and wraps distances round the lap', () => {
    const quarter = sampleCentreline(line, length / 4);
    expect(quarter.x).toBeCloseTo(0, 1);
    expect(quarter.y).toBeCloseTo(100, 1);
    const before = sampleCentreline(line, -10);
    const wrapped = sampleCentreline(line, length - 10);
    expect(before.x).toBeCloseTo(wrapped.x, 9);
    expect(before.y).toBeCloseTo(wrapped.y, 9);
    const after = sampleCentreline(line, length + 5);
    expect(after.x).toBeCloseTo(sampleCentreline(line, 5).x, 9);
  });

  it('interpolates on the closing segment', () => {
    const last = points[points.length - 1];
    const sample = sampleCentreline(line, (last.distance_m + length) / 2);
    expect(sample.x).toBeCloseTo((last.x + points[0].x) / 2, 6);
    expect(sample.y).toBeCloseTo((last.y + points[0].y) / 2, 6);
  });

  it('writes into the object it is given', () => {
    const out = sampleCentreline(line, 0);
    expect(sampleCentreline(line, 20, out)).toBe(out);
  });
});

describe('limitOffset', () => {
  const tight = { curvature: 0.2, insideLimit: 4 };
  it('clamps offsets on the inside of the bend only', () => {
    expect(limitOffset(40, tight)).toBe(4);
    expect(limitOffset(3, tight)).toBe(3);
    expect(limitOffset(-40, tight)).toBe(-40);
    expect(limitOffset(-40, { curvature: -0.2, insideLimit: 4 })).toBe(-4);
    expect(limitOffset(40, { curvature: 0, insideLimit: Infinity })).toBe(40);
  });
});

describe('buildRibbon', () => {
  const { points, length } = circle(100);
  const line = prepareCentreline(points, length);
  const tarmac = buildRibbon(line, { left: 6, right: -6, tileAcross: 4, tileAlong: 4 });

  it('has a ring per point plus a closing ring that repeats the first', () => {
    const rings = points.length + 1;
    expect(tarmac.positions.length).toBe(rings * 6);
    expect(tarmac.indices.length).toBe((rings - 1) * 6);
    expect(vertex(tarmac, rings * 2 - 2)).toEqual(vertex(tarmac, 0).map(value => expect.closeTo(value, 3)));
  });

  it('puts the left edge left of the direction of travel, at the nominal width', () => {
    // At (100, 0) heading +y, left is -x: the left edge is at (94, 0), the right at (106, 0).
    expect(vertex(tarmac, 0)).toEqual([expect.closeTo(94, 3), 0, expect.closeTo(0, 3)]);
    expect(vertex(tarmac, 1)).toEqual([expect.closeTo(106, 3), 0, expect.closeTo(0, 3)]);
  });

  it('faces up and has upward normals on flat ground', () => {
    expect(faceNormals(tarmac).every(normal => normal[1] > 0)).toBe(true);
    for (let i = 0; i < tarmac.normals.length; i += 3) expect(tarmac.normals[i + 1]).toBeCloseTo(1, 9);
  });

  it('repeats the texture a whole number of times round the lap, so the line shows no seam', () => {
    const lastV = tarmac.uvs[tarmac.uvs.length - 1];
    expect(lastV).toBeCloseTo(Math.round(lastV), 9);
    expect(lastV).toBeCloseTo(length / 4, 0);
    expect([tarmac.uvs[0], tarmac.uvs[2]]).toEqual([1.5, -1.5]);
  });

  it('follows elevation and tilts normals on a gradient', () => {
    const hill = circle(100, 1, angle => 10 * Math.sin(angle));
    const hilly = buildRibbon(prepareCentreline(hill.points, hill.length), { left: 6, right: -6 });
    const quarter = Math.round(hill.points.length / 4);
    expect(hilly.positions[quarter * 6 + 1]).toBeCloseTo(10, 3);
    // At the start the road climbs at 10 m per 100 m of arc: the normal leans back against the direction of travel (+y in the track frame, -z in three.js).
    expect(hilly.normals[2]).toBeGreaterThan(0.05);
    expect(hilly.normals[1]).toBeLessThan(1);
  });

  it('slopes a verge down at its outer edge and keeps it facing up', () => {
    const verge = buildRibbon(line, { left: 40, right: 6, leftLift: -0.6 });
    expect(vertex(verge, 0)[1]).toBeCloseTo(-0.6, 6);
    expect(vertex(verge, 1)[1]).toBeCloseTo(0, 6);
    expect(faceNormals(verge).every(normal => normal[1] > 0)).toBe(true);
  });

  it('does not fold on the inside of a hairpin', () => {
    const hairpin = circle(12);
    const tight = prepareCentreline(hairpin.points, hairpin.length);
    const inside = buildRibbon(tight, { left: 40, right: 6 });
    expect(faceNormals(inside).every(normal => normal[1] >= 0)).toBe(true);
    // The inner edge stops at 0.8 × the radius from the centreline.
    expect(Math.hypot(inside.positions[0], inside.positions[2])).toBeCloseTo(12 - 9.6, 3);
  });

  it('builds a short strip across the start/finish line', () => {
    expect(ribbonStations(line, -0.5, 0.5)).toEqual([-0.5, 0, 0.5]);
    const strip = buildRibbon(line, { left: 6, right: -6, start: -0.5, end: 0.5 });
    expect(strip.positions.length).toBe(3 * 6);
    expect(vertex(strip, 2)).toEqual([expect.closeTo(94, 3), 0, expect.closeTo(0, 3)]);
    // Half a metre before the line along the centreline; the left edge, on the inside, covers 94/100 of that.
    expect(vertex(strip, 0)[2]).toBeCloseTo(0.47, 2);
  });

  it('returns empty data for an empty range or line', () => {
    expect(buildRibbon(line, { left: 1, right: 0, start: 5, end: 5 }).indices.length).toBe(0);
    expect(buildRibbon(prepareCentreline([], 0), { left: 1, right: 0 }).positions.length).toBe(0);
  });

  it('meshes the coarse fixture track', () => {
    const fixture = prepareCentreline(trackFixture.centreline, trackFixture.length_m);
    const data = buildRibbon(fixture, { left: trackFixture.width_m / 2, right: -trackFixture.width_m / 2 });
    expect(data.positions.length).toBe((trackFixture.centreline.length + 1) * 6);
    expect(Array.from(data.positions).every(Number.isFinite)).toBe(true);
  });
});

describe('circuitExtent', () => {
  it('finds the centre, radius and height range', () => {
    const { points, length } = circle(500, 2, angle => 5 + 5 * Math.sin(angle));
    const extent = circuitExtent(prepareCentreline(points, length));
    expect(extent.centreX).toBeCloseTo(0, 0);
    expect(extent.radius).toBeCloseTo(500, 0);
    expect(extent.minZ).toBeCloseTo(0, 2);
    expect(extent.maxZ).toBeCloseTo(10, 2);
    expect(extent.span).toBeCloseTo(1000, 0);
  });
});

describe('corner labels', () => {
  const corner: Corner = { number: 4, letter: 'a', x: -100, y: 100, z: 4, distance_m: 157, angle_deg: 90, side: 'left' };
  it('reads like the track map', () => {
    expect(cornerLabel(corner)).toBe('4a');
    expect(cornerLabel({ number: 12, letter: '' })).toBe('12');
  });
  it('is pushed out along angle_deg and raised', () => {
    const [x, y, z] = cornerLabelPosition(corner, 40, 8);
    expect(x).toBeCloseTo(-100, 9);
    expect(y).toBeCloseTo(12, 9);
    expect(z).toBeCloseTo(-140, 9);
  });
});

describe('mergeRibbons', () => {
  it('concatenates ribbons and shifts the indices of later parts', () => {
    const { points, length } = circle(100);
    const line = prepareCentreline(points, length);
    const a = buildRibbon(line, { left: 7, right: 6, start: 10, end: 12 });
    const b = buildRibbon(line, { left: -6, right: -7, start: 300, end: 301 });
    const merged = mergeRibbons([a, b]);
    const aVertices = a.positions.length / 3;
    expect(merged.positions.length).toBe(a.positions.length + b.positions.length);
    expect(Array.from(merged.indices.slice(0, a.indices.length))).toEqual(Array.from(a.indices));
    expect(Array.from(merged.indices.slice(a.indices.length))).toEqual(Array.from(b.indices, i => i + aVertices));
    expect(Array.from(merged.uvs.slice(aVertices * 2))).toEqual(Array.from(b.uvs));
    expect(mergeRibbons([]).positions.length).toBe(0);
  });
});
