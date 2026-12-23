import { describe, expect, it, vi } from 'vitest';
import { carTime, createPlaybackTime, longestLap } from './playback';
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
