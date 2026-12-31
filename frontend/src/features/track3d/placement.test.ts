import { describe, expect, it } from 'vitest';
import {
  alongTrackGap, channelsAt, emptyPlacement, headingFromTangent, labelRows, markOverlaps, MAX_SAMPLE_GAP_S, pitchFromSlope, placeAtTime, sampleIndexAt, timeAtDistance,
  type Placement,
} from './placement';
import { prepareCentreline, sampleCentreline } from './geometry';
import type { CarSample, CentrelinePoint, PositionSample } from './types';

const sample = (t_s: number, distance_m: number, pit_lane = false): PositionSample => ({ t_s, x: 0, y: 0, z: 0, distance_m, pit_lane });

/** Position samples every `step` seconds over [from, to], at a steady `speed` m/s, crossing the line (distance 0) at t = 0. */
function steady(from: number, to: number, { step = 0.25, speed = 50 } = {}): PositionSample[] {
  const samples: PositionSample[] = [];
  for (let t = from; t <= to + 1e-9; t += step) samples.push(sample(Number(t.toFixed(6)), t * speed));
  return samples;
}

/** The same steady lap with the samples strictly inside (start, end) removed: a source gap. */
const withGap = (samples: PositionSample[], start: number, end: number) => samples.filter(row => row.t_s <= start || row.t_s >= end);

/** A closed circle centreline, anticlockwise from (radius, 0), one point per metre. */
function circleLine(radius = 100) {
  const length = 2 * Math.PI * radius;
  const count = Math.round(length);
  const points: CentrelinePoint[] = Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * 2 * Math.PI;
    return { x: radius * Math.cos(angle), y: radius * Math.sin(angle), z: 0, distance_m: (i / count) * length, curvature: 1 / radius };
  });
  return prepareCentreline(points, length);
}

describe('sampleIndexAt', () => {
  const samples = [sample(0, 0), sample(1, 10), sample(2, 20)];
  it('finds the last sample at or before the time', () => {
    expect(sampleIndexAt(samples, -0.5)).toBe(-1);
    expect(sampleIndexAt(samples, 0)).toBe(0);
    expect(sampleIndexAt(samples, 1.5)).toBe(1);
    expect(sampleIndexAt(samples, 2)).toBe(2);
    expect(sampleIndexAt(samples, 9)).toBe(2);
    expect(sampleIndexAt([], 1)).toBe(-1);
  });
});

describe('placeAtTime', () => {
  it('interpolates distance linearly between the samples either side', () => {
    const place = placeAtTime([sample(0, 0), sample(0.25, 12), sample(0.5, 26)], 0.375);
    expect(place.visibility).toBe('shown');
    expect(place.distance).toBeCloseTo(19, 9);
    expect(place.nearestGap).toBeCloseTo(0.125, 9);
  });

  it('keeps a car visible through a 1.5 s gap, interpolated along the lap', () => {
    const position = withGap(steady(-2, 30), 10, 11.5);
    for (const t of [10.25, 10.75, 11.25]) {
      const place = placeAtTime(position, t);
      expect(place.visibility).toBe('shown');
      expect(place.distance).toBeCloseTo(t * 50, 6);
    }
    expect(placeAtTime(position, 10.75).nearestGap).toBeCloseTo(0.75, 9);
  });

  it('hides a car as "no data" only in the part of a 3 s gap more than 1.0 s from a sample', () => {
    const position = withGap(steady(-2, 30), 10, 13);
    expect(placeAtTime(position, 10.9).visibility).toBe('shown');
    expect(placeAtTime(position, 11).visibility).toBe('shown'); // exactly 1.0 s: not "more than"
    for (const t of [11.1, 11.5, 11.9]) {
      const place = placeAtTime(position, t);
      expect(place.visibility).toBe('no_data');
      expect(Number.isNaN(place.distance)).toBe(true);
    }
    expect(placeAtTime(position, 12.1).visibility).toBe('shown');
    expect(placeAtTime(position, 12.1).distance).toBeCloseTo(12.1 * 50, 6);
  });

  it('holds the end samples within 1.0 s and never extrapolates beyond them', () => {
    const position = steady(-2, 90);
    expect(placeAtTime(position, -2.5)).toMatchObject({ visibility: 'shown', distance: -100 });
    expect(placeAtTime(position, 90.8)).toMatchObject({ visibility: 'shown', distance: 4500 });
    expect(placeAtTime(position, -2 - MAX_SAMPLE_GAP_S - 0.01).visibility).toBe('no_data');
    expect(placeAtTime(position, 92).visibility).toBe('no_data');
  });

  it('has no data without samples or without a time', () => {
    expect(placeAtTime([], 1)).toEqual({ visibility: 'no_data', distance: Number.NaN, nearestGap: Infinity });
    expect(placeAtTime(steady(0, 5), Number.NaN).visibility).toBe('no_data');
  });

  it('hides a car "in pit lane" when its nearest sample is flagged pit_lane', () => {
    // A pit-in lap: from t = 80 s the car is on the feed's pit-lane line; distance still never decreases.
    const position = steady(-2, 90).map(row => (row.t_s >= 80 ? { ...row, pit_lane: true } : row));
    expect(placeAtTime(position, 79.8).visibility).toBe('shown'); // nearest is 79.75, still on track
    expect(placeAtTime(position, 79.9).visibility).toBe('pit_lane'); // nearest is 80.0
    const inPits = placeAtTime(position, 85.1);
    expect(inPits.visibility).toBe('pit_lane');
    expect(inPits.distance).toBeCloseTo(85.1 * 50, 6);
  });

  it('gives negative distances before the line on a standing start, placed on the centreline behind it', () => {
    // On the grid 8 m behind the line, stationary, then away.
    const position = [sample(-2, -8), sample(-1.75, -8), sample(-1.5, -8), sample(-1.25, -7.6), sample(-1, -6.4), sample(-0.5, -2.5), sample(0, 0), sample(0.5, 5)];
    expect(placeAtTime(position, -1.6).distance).toBe(-8);
    expect(placeAtTime(position, -0.75).distance).toBeCloseTo(-4.45, 9);
    const line = circleLine();
    const behind = sampleCentreline(line, placeAtTime(position, -1.6).distance);
    const wrapped = sampleCentreline(line, line.length - 8);
    expect(behind.x).toBeCloseTo(wrapped.x, 9);
    expect(behind.y).toBeCloseTo(wrapped.y, 9);
    expect(behind.y).toBeLessThan(0); // anticlockwise from (100, 0): just before the line is below the x axis
  });

  it('wraps past the end of the lap onto the start of the centreline', () => {
    const line = circleLine();
    const lapTime = line.length / 50;
    const position = steady(-2, lapTime + 2);
    const after = placeAtTime(position, lapTime + 0.6);
    expect(after.distance).toBeCloseTo(line.length + 30, 6);
    const there = sampleCentreline(line, after.distance), start = sampleCentreline(line, 30);
    expect(there.x).toBeCloseTo(start.x, 9);
    expect(there.y).toBeCloseTo(start.y, 9);
  });

  it('writes into the object it is given, so frames allocate nothing', () => {
    const out = emptyPlacement();
    expect(placeAtTime(steady(0, 5), 1, out)).toBe(out);
  });
});

describe('timeAtDistance (distance mode)', () => {
  it('inverts the lap distance by binary search', () => {
    const position = withGap(steady(-2, 90), 30, 31.5).map((row, i) => ({ ...row, distance_m: row.distance_m + (i % 3) * 0.4 }));
    for (const d of [-50, 0, 1, 777, 1530, 1560, 3000, 4499]) {
      const t = timeAtDistance(position, d);
      expect(t).not.toBeNull();
      expect(placeAtTime(position, t!).distance).toBeCloseTo(d, 6);
    }
    expect(timeAtDistance(position, 1000)).toBeCloseTo(20, 1);
  });

  it('gives the first time a stationary car reached the distance', () => {
    const position = [sample(-2, -8), sample(-1.75, -8), sample(-1.5, -8), sample(-1, -6), sample(0, 0)];
    expect(timeAtDistance(position, -8)).toBe(-2);
    expect(timeAtDistance(position, -7)).toBeCloseTo(-1.25, 9);
  });

  it('is null outside the distances the samples cover', () => {
    const position = steady(0, 10);
    expect(timeAtDistance(position, -0.1)).toBeNull();
    expect(timeAtDistance(position, 500.1)).toBeNull();
    expect(timeAtDistance([], 0)).toBeNull();
    expect(timeAtDistance(position, Number.NaN)).toBeNull();
  });
});

describe('heading and pitch', () => {
  it('turns the tangent into a heading counter-clockwise from +x', () => {
    expect(headingFromTangent(1, 0)).toBe(0);
    expect(headingFromTangent(0, 1)).toBeCloseTo(Math.PI / 2, 12);
    expect(headingFromTangent(-1, 0)).toBeCloseTo(Math.PI, 12);
    expect(headingFromTangent(0, -1)).toBeCloseTo(-Math.PI / 2, 12);
  });

  it('points a model facing +x along the tangent once mapped to three.js', () => {
    // Yaw θ about three.js +y takes +x to (cos θ, 0, -sin θ); the tangent (tx, ty) maps to (tx, 0, -ty).
    const [tx, ty] = [Math.cos(2.2), Math.sin(2.2)];
    const yaw = headingFromTangent(tx, ty);
    expect(Math.cos(yaw)).toBeCloseTo(tx, 12);
    expect(-Math.sin(yaw)).toBeCloseTo(-ty, 12);
  });

  it('pitches the nose up on a climb', () => {
    expect(pitchFromSlope(0)).toBe(0);
    expect(pitchFromSlope(0.1)).toBeCloseTo(Math.atan(0.1), 12);
    expect(pitchFromSlope(-0.1)).toBeLessThan(0);
  });
});

describe('channelsAt', () => {
  const car = (t_s: number, values: Partial<CarSample>): CarSample => ({ t_s, speed_kph: 200, gear: 6, throttle_pct: 100, brake: 0, rpm: 11000, drs: null, ...values });
  const samples = [
    car(0, { speed_kph: 300, gear: 8, throttle_pct: 100, brake: 0, rpm: 11800 }),
    car(0.24, { speed_kph: 280, gear: 7, throttle_pct: 0, brake: 1, rpm: 11000 }),
    car(0.48, { speed_kph: null, gear: 7, throttle_pct: 0, brake: 1, rpm: null }),
    car(0.72, { speed_kph: 200, gear: 5, throttle_pct: 20, brake: 0, rpm: 9000 }),
  ];

  it('interpolates speed, throttle and RPM, and steps gear, brake and DRS', () => {
    const values = channelsAt(samples, 0.18);
    expect(values.speed_kph).toBeCloseTo(285, 9);
    expect(values.throttle_pct).toBeCloseTo(25, 9);
    expect(values.rpm).toBeCloseTo(11200, 9);
    expect(values.gear).toBe(8);
    expect(values.brake).toBe(0);
    expect(values.drs).toBeNull();
  });

  it('keeps nulls null instead of inventing a value', () => {
    const between = channelsAt(samples, 0.36);
    expect(between.speed_kph).toBeNull();
    expect(between.rpm).toBeNull();
    expect(between.throttle_pct).toBe(0);
    expect(between.gear).toBe(7);
    expect(channelsAt(samples, 0.24).speed_kph).toBe(280); // exactly on a sample with a value
  });

  it('has no values more than 1.0 s from a car sample', () => {
    const gappy = [car(0, {}), car(3, {})];
    expect(channelsAt(gappy, 0.9).speed_kph).toBe(200);
    expect(channelsAt(gappy, 1.5)).toEqual({ speed_kph: null, gear: null, throttle_pct: null, brake: null, rpm: null, drs: null });
    expect(channelsAt([], 0).gear).toBeNull();
  });

  it('holds the nearest end sample just outside the samples', () => {
    expect(channelsAt(samples, -0.5)).toMatchObject({ speed_kph: 300, gear: 8 });
    expect(channelsAt(samples, 1.2)).toMatchObject({ speed_kph: 200, gear: 5 });
  });
});

describe('overlaps', () => {
  const at = (distance: number, visibility: Placement['visibility'] = 'shown'): Placement => ({ visibility, distance, nearestGap: 0 });
  const LENGTH = 5000;

  it('measures along the track the short way round', () => {
    expect(alongTrackGap(100, 103, LENGTH)).toBe(3);
    expect(alongTrackGap(5, LENGTH + 2, LENGTH)).toBe(3);
    expect(alongTrackGap(-4, 2, LENGTH)).toBe(6);
    expect(alongTrackGap(10, 4990, LENGTH)).toBe(20);
  });

  it('marks two cars 3 m apart and leaves cars 20 m apart opaque', () => {
    expect(markOverlaps([at(1200), at(1203)], LENGTH, [])).toEqual([true, true]);
    expect(markOverlaps([at(1200), at(1220)], LENGTH, [])).toEqual([false, false]);
    expect(markOverlaps([at(1200), at(1206)], LENGTH, [])).toEqual([true, true]); // within 6 m
  });

  it('marks only the cars that overlap, across the line too', () => {
    expect(markOverlaps([at(3), at(900), at(LENGTH + 1), at(1500)], LENGTH, [])).toEqual([true, false, true, false]);
  });

  it('never marks hidden cars', () => {
    expect(markOverlaps([at(1200), at(1201, 'no_data'), at(1202, 'pit_lane')], LENGTH, [])).toEqual([false, false, false]);
  });

  it('reuses the array it is given', () => {
    const out = [true, true, true, true, true];
    expect(markOverlaps([at(0), at(100)], LENGTH, out)).toBe(out);
    expect(out).toEqual([false, false]);
  });

  it('stacks the labels of overlapping cars', () => {
    expect(labelRows([at(1200), at(1203), at(1205), at(3000)], LENGTH, [])).toEqual([0, 1, 2, 0]);
    expect(labelRows([at(1200), at(1201, 'no_data'), at(1202)], LENGTH, [])).toEqual([0, 0, 1]);
  });

  it('in distance mode, where every car is at the slider distance, keeps all four visible and their labels in four rows', () => {
    const together = [at(1850), at(1850), at(1850), at(1850)];
    expect(markOverlaps(together, LENGTH, [])).toEqual([true, true, true, true]);
    expect(labelRows(together, LENGTH, [])).toEqual([0, 1, 2, 3]);
  });
});
