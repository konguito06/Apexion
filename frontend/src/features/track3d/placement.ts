// Where a car is at a moment of its lap (design D9), from its source samples only. Pure: no React and no three.js.
// Called every frame for every car, so nothing here allocates: results are written into objects the caller owns.
import type { CarSample, PositionSample } from './types';

/** A car is hidden as "no data" when its nearest position sample is further than this from the moment shown (D9). */
export const MAX_SAMPLE_GAP_S = 1.0;
/** Cars this close along the track are drawn semi-transparent, so overlapping laps stay visible (D9). */
export const OVERLAP_M = 6;

const EPS = 1e-9;

/** Shown on the centreline; hidden because no position sample is near enough; or hidden because the car is in the pit lane. */
export type CarVisibility = 'shown' | 'no_data' | 'pit_lane';

/** What a hidden car is labelled with (track-3d-viewer spec, "Car motion without invented data"). */
export const HIDDEN_TEXT: Record<Exclude<CarVisibility, 'shown'>, string> = { no_data: 'no data', pit_lane: 'in pit lane' };

export type Placement = {
  visibility: CarVisibility;
  /**
   * Metres along the lap from the start/finish line, interpolated between the bracketing position samples. Negative
   * before the line and beyond the track length after it, as the trace gives it; NaN when there is no data.
   */
  distance: number;
  /** Seconds from the moment shown to the nearest position sample (Infinity without samples). */
  nearestGap: number;
};

export const emptyPlacement = (): Placement => ({ visibility: 'no_data', distance: Number.NaN, nearestGap: Infinity });

/** Index of the last sample at or before `t`, or -1 before the first. Samples are in time order. */
export function sampleIndexAt(samples: readonly { t_s: number }[], t: number): number {
  let low = 0, high = samples.length - 1, found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (samples[mid].t_s <= t) { found = mid; low = mid + 1; } else high = mid - 1;
  }
  return found;
}

/** Index of the sample nearest to `t` (the earlier one on a tie), given `sampleIndexAt`'s answer. */
function nearestIndex(samples: readonly { t_s: number }[], t: number, index: number): number {
  if (index < 0) return 0;
  if (index >= samples.length - 1) return samples.length - 1;
  return t - samples[index].t_s <= samples[index + 1].t_s - t ? index : index + 1;
}

/**
 * The car's place at `t` seconds from its lap start (D9):
 * - "no data" when the nearest position sample is more than 1.0 s away, so only inside gaps longer than 2 s;
 * - "pit lane" when that nearest sample is flagged `pit_lane`;
 * - otherwise shown, at the distance interpolated linearly between the samples either side of `t`. Within 1.0 s
 *   outside the samples, the car holds the first or last sample's distance: nothing is extrapolated.
 */
export function placeAtTime(position: readonly PositionSample[], t: number, out: Placement = emptyPlacement()): Placement {
  const count = position.length;
  if (count === 0 || !Number.isFinite(t)) {
    out.visibility = 'no_data'; out.distance = Number.NaN; out.nearestGap = Infinity;
    return out;
  }
  const index = sampleIndexAt(position, t);
  const nearest = nearestIndex(position, t, index);
  out.nearestGap = Math.abs(t - position[nearest].t_s);
  if (out.nearestGap > MAX_SAMPLE_GAP_S) {
    out.visibility = 'no_data'; out.distance = Number.NaN;
    return out;
  }
  if (index < 0 || index >= count - 1) out.distance = position[index < 0 ? 0 : count - 1].distance_m;
  else {
    const a = position[index], b = position[index + 1];
    const span = b.t_s - a.t_s;
    out.distance = span > EPS ? a.distance_m + (b.distance_m - a.distance_m) * ((t - a.t_s) / span) : a.distance_m;
  }
  out.visibility = position[nearest].pit_lane ? 'pit_lane' : 'shown';
  return out;
}

/**
 * Distance mode: the lap time at which the car first reached `distance` (D9), by binary search over the trace's
 * never-decreasing `distance_m`, interpolated linearly in time. Null outside the distances the samples cover.
 */
export function timeAtDistance(position: readonly PositionSample[], distance: number): number | null {
  const count = position.length;
  if (count === 0 || !Number.isFinite(distance)) return null;
  if (distance < position[0].distance_m || distance > position[count - 1].distance_m) return null;
  // First sample at or beyond the distance.
  let low = 0, high = count - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (position[mid].distance_m >= distance) high = mid; else low = mid + 1;
  }
  if (low === 0) return position[0].t_s;
  const a = position[low - 1], b = position[low];
  const span = b.distance_m - a.distance_m;
  return span > EPS ? a.t_s + (b.t_s - a.t_s) * ((distance - a.distance_m) / span) : b.t_s;
}

/**
 * Heading in radians, counter-clockwise from +x in the track frame, from the centreline's unit tangent. Because the
 * mapping to three.js is a rotation about x, this is also the yaw about three.js +y of a model facing +x.
 */
export const headingFromTangent = (tx: number, ty: number) => Math.atan2(ty, tx);

/** Nose-up pitch in radians from the centreline's gradient (dz/ds), so a car on a hill sits along the road. */
export const pitchFromSlope = (slope: number) => Math.atan(slope);

/** Car channels at a moment of the lap. Null when the source has no value there: never zero or "off" in its place. */
export type ChannelValues = { speed_kph: number | null; gear: number | null; throttle_pct: number | null; brake: 0 | 1 | null; rpm: number | null; drs: number | null };

export const emptyChannels = (): ChannelValues => ({ speed_kph: null, gear: null, throttle_pct: null, brake: null, rpm: null, drs: null });

/** Linear between two values, or null when the one that matters is missing. At either end, only that sample counts. */
function lerpOrNull(a: number | null, b: number | null, fraction: number): number | null {
  if (fraction <= 0) return a;
  if (fraction >= 1) return b;
  return a === null || b === null ? null : a + (b - a) * fraction;
}

/**
 * Channel values at `t` (D9): speed, RPM and throttle linear between the car samples either side; gear, brake and
 * DRS the latest value at or before `t`. A null stays null. Like positions, nothing is shown more than 1.0 s from
 * the nearest car sample (all null), and within 1.0 s outside the samples the nearest end sample holds.
 */
export function channelsAt(car: readonly CarSample[], t: number, out: ChannelValues = emptyChannels()): ChannelValues {
  const count = car.length;
  const index = count > 0 && Number.isFinite(t) ? sampleIndexAt(car, t) : -1;
  if (count === 0 || !Number.isFinite(t) || Math.abs(t - car[nearestIndex(car, t, index)].t_s) > MAX_SAMPLE_GAP_S) {
    out.speed_kph = null; out.gear = null; out.throttle_pct = null; out.brake = null; out.rpm = null; out.drs = null;
    return out;
  }
  const a = car[Math.min(Math.max(index, 0), count - 1)];
  const inside = index >= 0 && index < count - 1;
  const b = inside ? car[index + 1] : a;
  const span = b.t_s - a.t_s;
  const fraction = inside && span > EPS ? (t - a.t_s) / span : 0;
  out.speed_kph = lerpOrNull(a.speed_kph, b.speed_kph, fraction);
  out.throttle_pct = lerpOrNull(a.throttle_pct, b.throttle_pct, fraction);
  out.rpm = lerpOrNull(a.rpm, b.rpm, fraction);
  out.gear = a.gear;
  out.brake = a.brake;
  out.drs = a.drs;
  return out;
}

/**
 * Metres between two distances along a closed track, the short way round: a car just past the line (5 m) and one
 * finishing its lap (length + 2 m) are 3 m apart.
 */
export function alongTrackGap(a: number, b: number, lengthM: number): number {
  const diff = Math.abs(a - b);
  if (!(lengthM > 0)) return diff;
  const wrapped = diff % lengthM;
  return Math.min(wrapped, lengthM - wrapped);
}

/**
 * Marks every shown car that is within 6 m of another shown car along the track (D9), written into `out` (one flag
 * per placement). Hidden cars never overlap.
 */
export function markOverlaps(placements: readonly Placement[], lengthM: number, out: boolean[]): boolean[] {
  out.length = placements.length;
  out.fill(false);
  for (let i = 0; i < placements.length; i += 1) {
    if (placements[i].visibility !== 'shown') continue;
    for (let j = i + 1; j < placements.length; j += 1) {
      if (placements[j].visibility !== 'shown') continue;
      if (alongTrackGap(placements[i].distance, placements[j].distance, lengthM) <= OVERLAP_M) { out[i] = true; out[j] = true; }
    }
  }
  return out;
}

/**
 * How many label rows to lift each car's label, so the labels of overlapping cars stack instead of covering each
 * other: the number of earlier shown cars within 6 m of it. Written into `out`.
 */
export function labelRows(placements: readonly Placement[], lengthM: number, out: number[]): number[] {
  out.length = placements.length;
  out.fill(0);
  for (let i = 0; i < placements.length; i += 1) {
    if (placements[i].visibility !== 'shown') continue;
    for (let j = 0; j < i; j += 1) {
      if (placements[j].visibility === 'shown' && alongTrackGap(placements[i].distance, placements[j].distance, lengthM) <= OVERLAP_M) out[i] += 1;
    }
  }
  return out;
}
