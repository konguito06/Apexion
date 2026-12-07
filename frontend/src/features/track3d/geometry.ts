// Pure geometry for the 3D scene: no three.js and no React, so it is cheap to test and safe to import anywhere.
// Inputs are in the track frame (metres, right-handed, z up). Outputs meant for the GPU are already in three.js
// coordinates (y up), using the mapping (x, y, z) → (x, z, −y), which is a proper rotation: windings and normals survive it.
import type { CentrelinePoint, Corner } from './types';

/** Track point (metres, z up) to three.js (y up): (x, y, z) → (x, z, −y). */
export const toThree = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];

/**
 * A closed centreline prepared for sampling: parallel typed arrays, one entry per source point.
 * The closing segment runs from the last point back to the first, ending at `length`.
 */
export type Centreline = {
  count: number;
  length: number;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  d: Float64Array;
  /** Unit tangent in the ground plane, in the direction of travel. */
  tx: Float64Array;
  ty: Float64Array;
  /** Gradient dz/ds, for surface normals. */
  slope: Float64Array;
  /** 1/m, positive in left-hand bends (the source's sign). */
  curvature: Float64Array;
  /**
   * The furthest a ribbon edge may sit from the centreline on the inside of the bend before the offset curve folds
   * over itself (a fraction of the bend radius), smoothed along the track. Infinity on straights.
   */
  insideLimit: Float64Array;
};

/** Ribbon edges on the inside of a bend stop at this fraction of the radius, so tight hairpins don't fold the mesh. */
export const INSIDE_RADIUS_FRACTION = 0.8;
/** How fast that limit may change along the track (metres of offset per metre of distance), so edges stay smooth. */
const INSIDE_LIMIT_RATE = 1;

const EPS = 1e-9;

/** Wrap a distance into [0, length). */
export const wrapDistance = (distance: number, length: number) => ((distance % length) + length) % length;

/** Prepare the API's closed centreline (first point on the start/finish line at distance 0) for sampling and meshing. */
export function prepareCentreline(points: CentrelinePoint[], lengthM: number): Centreline {
  const count = points.length;
  const x = new Float64Array(count), y = new Float64Array(count), z = new Float64Array(count), d = new Float64Array(count);
  const tx = new Float64Array(count), ty = new Float64Array(count), slope = new Float64Array(count), curvature = new Float64Array(count);
  const insideLimit = new Float64Array(count);
  points.forEach((point, i) => { x[i] = point.x; y[i] = point.y; z[i] = point.z; d[i] = point.distance_m; curvature[i] = point.curvature; });
  // Trust length_m, unless it doesn't reach past the last point (then measure the closing segment).
  const closing = count > 1 ? Math.hypot(x[0] - x[count - 1], y[0] - y[count - 1]) : 0;
  const length = count > 0 && lengthM > d[count - 1] ? lengthM : (count > 0 ? d[count - 1] + closing : 0);

  let lastTx = 1, lastTy = 0;
  for (let i = 0; i < count; i += 1) {
    const prev = (i - 1 + count) % count, next = (i + 1) % count;
    const dx = x[next] - x[prev], dy = y[next] - y[prev];
    const run = Math.hypot(dx, dy);
    // Duplicate points give no direction; keep the previous one.
    if (run > EPS) { lastTx = dx / run; lastTy = dy / run; }
    tx[i] = lastTx; ty[i] = lastTy;
    slope[i] = run > EPS ? (z[next] - z[prev]) / run : 0;
    insideLimit[i] = Math.abs(curvature[i]) > EPS ? INSIDE_RADIUS_FRACTION / Math.abs(curvature[i]) : Infinity;
  }
  // Rate-limit the inside limit in both directions, twice round the loop so the wrap at the line is covered.
  if (count > 1) {
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < count; i += 1) {
        const prev = (i - 1 + count) % count;
        const step = i === 0 ? length - d[prev] : d[i] - d[prev];
        insideLimit[i] = Math.min(insideLimit[i], insideLimit[prev] + INSIDE_LIMIT_RATE * Math.max(step, 0));
      }
      for (let i = count - 1; i >= 0; i -= 1) {
        const next = (i + 1) % count;
        const step = next === 0 ? length - d[i] : d[next] - d[i];
        insideLimit[i] = Math.min(insideLimit[i], insideLimit[next] + INSIDE_LIMIT_RATE * Math.max(step, 0));
      }
    }
  }
  return { count, length, x, y, z, d, tx, ty, slope, curvature, insideLimit };
}

/** A point on the centreline at some distance, interpolated between source points. */
export type CentrelineSample = { x: number; y: number; z: number; tx: number; ty: number; slope: number; curvature: number; insideLimit: number };

export const emptySample = (): CentrelineSample => ({ x: 0, y: 0, z: 0, tx: 1, ty: 0, slope: 0, curvature: 0, insideLimit: Infinity });

/** Index of the segment containing `s` (already wrapped into [0, length)): d[i] ≤ s < d[i + 1], or the closing segment. */
function segmentAt(line: Centreline, s: number): number {
  let low = 0, high = line.count - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (line.d[mid] <= s) low = mid; else high = mid - 1;
  }
  return low;
}

/**
 * The centreline at `distance` (wrapped round the lap), written into `out` so per-frame callers allocate nothing.
 * Position, tangent and curvature are linear between the two source points either side.
 */
export function sampleCentreline(line: Centreline, distance: number, out: CentrelineSample = emptySample()): CentrelineSample {
  if (line.count === 0) return out;
  const s = wrapDistance(distance, line.length);
  const i = segmentAt(line, s);
  const j = (i + 1) % line.count;
  const end = j === 0 ? line.length : line.d[j];
  const span = end - line.d[i];
  const t = span > EPS ? Math.min(Math.max((s - line.d[i]) / span, 0), 1) : 0;
  const mix = (values: Float64Array) => values[i] + (values[j] - values[i]) * t;
  out.x = mix(line.x); out.y = mix(line.y); out.z = mix(line.z);
  const tx = mix(line.tx), ty = mix(line.ty), run = Math.hypot(tx, ty);
  // Opposite tangents (a reversal between points) would cancel; fall back to the segment's start.
  if (run > EPS) { out.tx = tx / run; out.ty = ty / run; } else { out.tx = line.tx[i]; out.ty = line.ty[i]; }
  out.slope = mix(line.slope);
  out.curvature = mix(line.curvature);
  const a = line.insideLimit[i], b = line.insideLimit[j];
  out.insideLimit = Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * t : Math.min(a, b);
  return out;
}

/**
 * Lateral offset after the inside-of-bend limit. Offsets are signed, positive to the left of the direction of travel;
 * a left-hand bend (positive curvature) has its inside on the left.
 */
export function limitOffset(offset: number, sample: Pick<CentrelineSample, 'curvature' | 'insideLimit'>): number {
  if (offset * sample.curvature <= 0) return offset;
  return Math.sign(offset) * Math.min(Math.abs(offset), sample.insideLimit);
}

export type RibbonSpec = {
  /** Signed lateral offsets of the two edges, in metres, positive to the left of travel; `left` > `right`. */
  left: number;
  right: number;
  /** Height added to the centreline at each edge, e.g. to slope a verge down at its outer edge. */
  leftLift?: number;
  rightLift?: number;
  /** Distance range along the lap; may run past the line (e.g. −0.5 to 0.5). Default: the whole lap. */
  start?: number;
  end?: number;
  /** Metres per texture repeat across (u) and along (v) the ribbon. Along a whole lap, v is adjusted to repeat a whole number of times so the seam at the line doesn't show. */
  tileAcross?: number;
  tileAlong?: number;
  /** Keep edges on the inside of bends within the fold limit (default true). */
  limitInside?: boolean;
};

/** Mesh data in three.js coordinates, ready for BufferAttributes. */
export type RibbonData = { positions: Float32Array; normals: Float32Array; uvs: Float32Array; indices: Uint32Array };

/** Distances at which a ribbon has a ring of vertices: the range's ends plus every source point inside it. */
export function ribbonStations(line: Centreline, start: number, end: number): number[] {
  if (line.count === 0 || !(end > start)) return [];
  const stations = [start];
  const firstLap = Math.floor(start / line.length);
  for (let lap = firstLap; lap * line.length < end; lap += 1) {
    const offset = lap * line.length;
    for (let i = 0; i < line.count; i += 1) {
      const s = offset + line.d[i];
      if (s > start + EPS && s < end - EPS) stations.push(s);
    }
  }
  stations.push(end);
  return stations;
}

/**
 * A strip following the centreline between two lateral offsets, with elevation, normals for lighting and UVs that
 * repeat a texture along the distance. Two vertices per station; triangles face up (counter-clockwise seen from above).
 */
export function buildRibbon(line: Centreline, spec: RibbonSpec): RibbonData {
  const fullLap = spec.start === undefined && spec.end === undefined;
  const start = spec.start ?? 0;
  const end = spec.end ?? line.length;
  const stations = ribbonStations(line, start, end);
  const rings = stations.length;
  const positions = new Float32Array(rings * 6), normals = new Float32Array(rings * 6), uvs = new Float32Array(rings * 4);
  const indices = new Uint32Array(Math.max(rings - 1, 0) * 6);
  if (rings < 2) return { positions, normals, uvs, indices };

  const tileAcross = spec.tileAcross ?? 1;
  let tileAlong = spec.tileAlong ?? 1;
  if (fullLap && line.length > 0) tileAlong = line.length / Math.max(1, Math.round(line.length / tileAlong));
  const leftLift = spec.leftLift ?? 0, rightLift = spec.rightLift ?? 0;
  const limitInside = spec.limitInside ?? true;
  const sample = emptySample();

  stations.forEach((s, ring) => {
    sampleCentreline(line, s, sample);
    const left = limitInside ? limitOffset(spec.left, sample) : spec.left;
    const right = limitInside ? limitOffset(spec.right, sample) : spec.right;
    // Left normal in the ground plane.
    const nx = -sample.ty, ny = sample.tx;
    // Surface normal from the tangent (with gradient) and the lateral direction (with the cross slope).
    const width = left - right;
    const crossSlope = width > EPS ? (leftLift - rightLift) / width : 0;
    let mx = sample.ty * crossSlope - sample.slope * sample.tx;
    let my = -sample.slope * sample.ty - sample.tx * crossSlope;
    let mz = 1;
    const norm = Math.hypot(mx, my, mz);
    mx /= norm; my /= norm; mz /= norm;
    const v = (s - (fullLap ? 0 : start)) / tileAlong;
    const edges: Array<[number, number]> = [[left, leftLift], [right, rightLift]];
    edges.forEach(([offset, lift], side) => {
      const [px, py, pz] = toThree(sample.x + nx * offset, sample.y + ny * offset, sample.z + lift);
      const vertex = ring * 2 + side;
      positions.set([px, py, pz], vertex * 3);
      normals.set(toThree(mx, my, mz), vertex * 3);
      uvs.set([offset / tileAcross, v], vertex * 2);
    });
  });
  for (let ring = 0; ring < rings - 1; ring += 1) {
    const l0 = ring * 2, r0 = l0 + 1, l1 = l0 + 2, r1 = l0 + 3;
    indices.set([l0, r0, l1, r0, r1, l1], ring * 6);
  }
  return { positions, normals, uvs, indices };
}

/** Even a tiny test track gets a scene this many metres across, so the camera range and fog stay sensible. */
const MIN_SPAN = 400;

/** Bounding values of the circuit, used to size the camera range, fog, sky and ground. */
export type CircuitExtent = { centreX: number; centreY: number; radius: number; minZ: number; maxZ: number; span: number };

export function circuitExtent(line: Centreline): CircuitExtent {
  if (line.count === 0) return { centreX: 0, centreY: 0, radius: 0, minZ: 0, maxZ: 0, span: MIN_SPAN };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < line.count; i += 1) {
    minX = Math.min(minX, line.x[i]); maxX = Math.max(maxX, line.x[i]);
    minY = Math.min(minY, line.y[i]); maxY = Math.max(maxY, line.y[i]);
    minZ = Math.min(minZ, line.z[i]); maxZ = Math.max(maxZ, line.z[i]);
  }
  const centreX = (minX + maxX) / 2, centreY = (minY + maxY) / 2;
  let radius = 0;
  for (let i = 0; i < line.count; i += 1) radius = Math.max(radius, Math.hypot(line.x[i] - centreX, line.y[i] - centreY));
  return { centreX, centreY, radius, minZ, maxZ, span: Math.max(2 * radius, MIN_SPAN) };
}


/** Corner labels sit this far from the corner, in the direction MultiViewer gives for its labels, and this high above it. */
export const CORNER_LABEL_OFFSET_M = 40;
export const CORNER_LABEL_HEIGHT_M = 8;

/** A corner's label text, e.g. "10" or "4a". */
export const cornerLabel = (corner: Pick<Corner, 'number' | 'letter'>) => `${corner.number}${corner.letter ?? ''}`;

/** Where a corner's number is drawn, in three.js coordinates: pushed out along `angle_deg` (track frame, counter-clockwise from +x). */
export function cornerLabelPosition(corner: Corner, offset = CORNER_LABEL_OFFSET_M, height = CORNER_LABEL_HEIGHT_M): [number, number, number] {
  const angle = (corner.angle_deg * Math.PI) / 180;
  return toThree(corner.x + Math.cos(angle) * offset, corner.y + Math.sin(angle) * offset, corner.z + height);
}

/** Several ribbons as one mesh (one draw call), with indices shifted to each part's vertices. */
export function mergeRibbons(parts: RibbonData[]): RibbonData {
  const vertices = parts.reduce((sum, part) => sum + part.positions.length / 3, 0);
  const indexCount = parts.reduce((sum, part) => sum + part.indices.length, 0);
  const merged: RibbonData = { positions: new Float32Array(vertices * 3), normals: new Float32Array(vertices * 3), uvs: new Float32Array(vertices * 2), indices: new Uint32Array(indexCount) };
  let vertex = 0, index = 0;
  for (const part of parts) {
    merged.positions.set(part.positions, vertex * 3);
    merged.normals.set(part.normals, vertex * 3);
    merged.uvs.set(part.uvs, vertex * 2);
    for (let i = 0; i < part.indices.length; i += 1) merged.indices[index + i] = part.indices[i] + vertex;
    vertex += part.positions.length / 3;
    index += part.indices.length;
  }
  return merged;
}
