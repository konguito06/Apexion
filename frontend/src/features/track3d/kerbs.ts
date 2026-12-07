// Decorative kerbs: placed from corner positions, not measured (the sources have no kerbs). Pure, so the spans are tested.
import { cornerLabel, wrapDistance } from './geometry';
import type { Corner } from './types';

/** A kerb runs from this far before the corner's distance to this far after it, tuned by eye (D11). */
export const KERB_BEFORE_M = 30;
export const KERB_AFTER_M = 30;
/** Kerb width beyond the tarmac edge. */
export const KERB_WIDTH_M = 1;

/**
 * One kerb on the inside of one or more corners. `start_m` is in [0, length); `end_m` is in (0, length]. When the kerb
 * crosses the start/finish line, `wraps` is true and `end_m` is smaller than `start_m`.
 */
export type KerbSpan = { corners: string[]; side: Corner['side']; start_m: number; end_m: number; wraps: boolean };

type Interval = { corners: string[]; start: number; end: number };

/**
 * Kerb spans for the inside of each corner, by distance along the lap. Kerbs on the same side that touch or overlap
 * (e.g. the two apexes of a long bend) are merged, so no two overlap and z-fight, including across the line.
 */
export function kerbSpans(corners: Corner[], lengthM: number, before = KERB_BEFORE_M, after = KERB_AFTER_M): KerbSpan[] {
  if (!(lengthM > 0) || corners.length === 0) return [];
  const span = Math.min(before + after, lengthM);
  const spans: KerbSpan[] = [];
  for (const side of ['left', 'right'] as const) {
    const intervals: Interval[] = corners
      .filter(corner => corner.side === side && Number.isFinite(corner.distance_m))
      .map(corner => { const start = wrapDistance(corner.distance_m - before, lengthM); return { corners: [cornerLabel(corner)], start, end: start + span }; })
      .sort((a, b) => a.start - b.start);
    const merged: Interval[] = [];
    for (const interval of intervals) {
      const last = merged.at(-1);
      if (last && interval.start <= last.end) {
        last.end = Math.max(last.end, interval.end);
        last.corners.push(...interval.corners);
      } else {
        merged.push({ ...interval, corners: [...interval.corners] });
      }
    }
    // The last kerb may run past the line into the first ones.
    while (merged.length > 1 && merged[merged.length - 1].end >= merged[0].start + lengthM) {
      const first = merged.shift() as Interval;
      const last = merged[merged.length - 1];
      last.end = Math.max(last.end, first.end + lengthM);
      last.corners.push(...first.corners);
    }
    for (const interval of merged) {
      if (interval.end - interval.start >= lengthM) {
        spans.push({ corners: interval.corners, side, start_m: 0, end_m: lengthM, wraps: false });
        continue;
      }
      const wraps = interval.end > lengthM;
      spans.push({ corners: interval.corners, side, start_m: interval.start, end_m: wraps ? interval.end - lengthM : interval.end, wraps });
    }
  }
  return spans.sort((a, b) => a.start_m - b.start_m);
}

/** The span as an increasing distance range for meshing (running past the line when it wraps). */
export const kerbRange = (kerb: KerbSpan, lengthM: number): [number, number] => [kerb.start_m, kerb.wraps ? kerb.end_m + lengthM : kerb.end_m];

/** Lateral offsets of a kerb (positive to the left of travel): a strip just outside the tarmac edge on the inside of the bend. */
export function kerbOffsets(side: Corner['side'], widthM: number, kerbWidth = KERB_WIDTH_M): { left: number; right: number } {
  const half = widthM / 2;
  return side === 'left' ? { left: half + kerbWidth, right: half } : { left: -half, right: -half - kerbWidth };
}
