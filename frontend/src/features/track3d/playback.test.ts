import { describe, expect, it, vi } from 'vitest';
import { carFinished, carTime, convertValue, createPlaybackTime, distanceAtTime, formatPlaybackValue, longestLap, referenceTimeAt, timelineEnd, timelineFor, type Timeline } from './playback';
import { traceFixture } from './fixtures';
import type { PositionSample, SceneCar } from './types';

const sample = (t_s: number, distance_m: number): PositionSample => ({ t_s, x: 0, y: 0, z: 0, distance_m, pit_lane: false });

describe('createPlaybackTime', () => {
  it('starts at 0 s in time mode and moves on set', () => {
    const playback = createPlaybackTime();
    expect(playback.state).toEqual({ mode: 'time', value: 0 });
    playback.set(12.5);
    expect(playback.state).toEqual({ mode: 'time', value: 12.5 });
    playback.set(1850, 'distance');
    expect(playback.state).toEqual({ mode: 'distance', value: 1850 });
  });

  it('tells subscribers about real changes only, until they unsubscribe', () => {
    const playback = createPlaybackTime({ mode: 'time', value: 3 });
    const listener = vi.fn();
    const unsubscribe = playback.subscribe(listener);
    playback.set(3);
    expect(listener).not.toHaveBeenCalled();
    playback.set(4);
    playback.set(4, 'distance');
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    playback.set(5);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps one state object, so the scene can read it every frame without copies', () => {
    const playback = createPlaybackTime();
    const state = playback.state;
    playback.set(7);
    expect(playback.state).toBe(state);
  });
});

describe('carTime', () => {
  const position = [sample(-2, -100), sample(0, 0), sample(10, 500), sample(20, 1000)];

  it('is the playback value in time mode', () => {
    expect(carTime({ mode: 'time', value: 8.25 }, position)).toBe(8.25);
  });

  it('holds a finished car at its own lap time in time mode, so it waits at the line', () => {
    expect(carTime({ mode: 'time', value: 19 }, position, 18.5)).toBe(18.5);
    expect(carTime({ mode: 'time', value: 12 }, position, 18.5)).toBe(12);
    expect(carTime({ mode: 'time', value: 30 }, position, null)).toBe(30);
  });

  it('is the moment the car reached the distance in distance mode', () => {
    expect(carTime({ mode: 'distance', value: 750 }, position)).toBeCloseTo(15, 9);
    expect(Number.isNaN(carTime({ mode: 'distance', value: 2000 }, position))).toBe(true);
  });
});

describe('longestLap', () => {
  const car = (key: string, trace: SceneCar['trace']): SceneCar => ({ key, ref: { driver: key, lap: 1 }, label: key, color: '#fff', trace });

  it('is the longest loaded lap time, ignoring laps still loading', () => {
    expect(longestLap([car('A', { ...traceFixture, lap_time_s: 88.1 }), car('B', { ...traceFixture, lap_time_s: 90.4 }), car('C', null)])).toBe(90.4);
  });

  it('falls back to the last position sample without a lap time, and to 0 with nothing loaded', () => {
    expect(longestLap([car('A', { ...traceFixture, lap_time_s: null })])).toBe(traceFixture.position.at(-1)!.t_s);
    expect(longestLap([car('A', null)])).toBe(0);
  });
});

describe('carFinished', () => {
  it('is true in time mode from the lap time on, and never in distance mode or without a lap time', () => {
    expect(carFinished({ mode: 'time', value: 88.0 }, 88.1)).toBe(false);
    expect(carFinished({ mode: 'time', value: 88.1 }, 88.1)).toBe(true);
    expect(carFinished({ mode: 'time', value: 90.4 }, 88.1)).toBe(true);
    expect(carFinished({ mode: 'distance', value: 9999 }, 88.1)).toBe(false);
    expect(carFinished({ mode: 'time', value: 90 }, null)).toBe(false);
  });
});

describe('timelineFor', () => {
  const car = (key: string, trace: SceneCar['trace']): SceneCar => ({ key, ref: { driver: key, lap: 1 }, label: key, color: '#fff', trace });

  it('runs to the longest lap in time mode and the track length in distance mode, anchored on the first loaded lap', () => {
    const first = { ...traceFixture, lap_time_s: 88.1 };
    const timeline = timelineFor([car('A', null), car('B', first), car('C', { ...traceFixture, lap_time_s: 90.4 })], 628.3);
    expect(timeline.durationS).toBe(90.4);
    expect(timeline.lengthM).toBe(628.3);
    expect(timeline.reference?.position).toBe(first.position);
    expect(timeline.reference?.lapTimeS).toBe(88.1);
    expect(timelineEnd(timeline, 'time')).toBe(90.4);
    expect(timelineEnd(timeline, 'distance')).toBe(628.3);
  });

  it('has no reference and nothing to play in either mode before a lap has loaded', () => {
    const timeline = timelineFor([car('A', null)], 628.3);
    expect(timeline).toEqual({ durationS: 0, lengthM: 628.3, reference: null });
    expect(timelineEnd(timeline, 'time')).toBe(0);
    expect(timelineEnd(timeline, 'distance')).toBe(0);
  });
});

describe('formatPlaybackValue', () => {
  it('reads seconds to a tenth in time mode and whole metres with a thousands separator in distance mode', () => {
    expect(formatPlaybackValue('time', 12.44)).toBe('12.4 s');
    expect(formatPlaybackValue('time', 92)).toBe('92.0 s');
    expect(formatPlaybackValue('distance', 1850.4)).toBe('1,850 m');
    expect(formatPlaybackValue('distance', Number.NaN)).toBe('—');
  });
});

describe('distanceAtTime', () => {
  const position = [sample(-2, -20), sample(0, 0), sample(10, 100), sample(20, 300)];

  it('interpolates between samples and holds the end samples outside them, gaps included', () => {
    expect(distanceAtTime(position, 5)).toBeCloseTo(50, 9);
    expect(distanceAtTime(position, 15)).toBeCloseTo(200, 9);
    expect(distanceAtTime(position, -5)).toBe(-20);
    expect(distanceAtTime(position, 25)).toBe(300);
    expect(Number.isNaN(distanceAtTime([], 5))).toBe(true);
  });
});

describe('referenceTimeAt', () => {
  it('inverts the distance, holding the first or last sample outside the lap', () => {
    const position = [sample(0, 0), sample(10, 100), sample(20, 300)];
    expect(referenceTimeAt(position, 200)).toBeCloseTo(15, 9);
    expect(referenceTimeAt(position, -10)).toBe(0);
    expect(referenceTimeAt(position, 400)).toBe(20);
    expect(referenceTimeAt([], 10)).toBe(0);
  });
});

describe('convertValue', () => {
  const position = [sample(-2, -20), sample(0, 0), sample(10, 100), sample(20, 300), sample(30, 600), sample(32, 660)];
  const timeline: Timeline = { durationS: 32, lengthM: 600, reference: { position, lapTimeS: 30 } };

  it("turns a moment into the first car's distance and back, so the first car stays in place", () => {
    expect(convertValue(15, 'time', 'distance', timeline)).toBeCloseTo(200, 9);
    expect(convertValue(200, 'distance', 'time', timeline)).toBeCloseTo(15, 9);
  });

  it('keeps the value inside the other slider', () => {
    expect(convertValue(31, 'time', 'distance', timeline)).toBe(600); // finished: waits at the line
    expect(convertValue(0, 'time', 'distance', timeline)).toBe(0);
    expect(convertValue(-1, 'distance', 'time', timeline)).toBe(0);
  });

  it('keeps the relative position without a loaded first lap', () => {
    expect(convertValue(16, 'time', 'distance', { ...timeline, reference: null })).toBeCloseTo(300, 9);
  });
});
