// The moment the cars show, as one small store shared by whatever drives it and the 3D scene, which reads it every
// frame. No React and no three.js, so the section can own it (and its controls, task 8.1) without loading the 3D chunk.
//
// How it is wired:
// - the section creates one `PlaybackTime` per comparison with `createPlaybackTime()` and passes it to the scene;
// - the play/pause clock (clock.ts) and the slider call `set()`;
// - the scene subscribes, so every change asks for one frame (rendering is on demand), and each car reads `state`
//   in that frame through `carTime`. Nothing is copied into React state on the way.
import { timeAtDistance } from './placement';
import type { PositionSample, SceneCar } from './types';

/** 'time': seconds from each lap's own start. 'distance': metres along the lap from the start/finish line. */
export type PlaybackMode = 'time' | 'distance';

export type PlaybackState = { mode: PlaybackMode; value: number };

export type PlaybackTime = {
  /** Read every frame; changed only through `set`. */
  readonly state: Readonly<PlaybackState>;
  /** Move to `value` (and switch mode when given). Listeners hear about real changes only. */
  set(value: number, mode?: PlaybackMode): void;
  /** Called after every change; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
};

export function createPlaybackTime(initial: PlaybackState = { mode: 'time', value: 0 }): PlaybackTime {
  const state: PlaybackState = { ...initial };
  const listeners = new Set<() => void>();
  return {
    state,
    set(value, mode = state.mode) {
      if (value === state.value && mode === state.mode) return;
      state.value = value;
      state.mode = mode;
      listeners.forEach(listener => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/**
 * The lap time a car shows for the playback state: in time mode the value itself, held at the car's own lap time once
 * it has finished (so it waits at the line); in distance mode the moment the car reached that distance (NaN when its
 * samples don't cover it, which the placement shows as "no data").
 */
export function carTime(state: Readonly<PlaybackState>, position: readonly PositionSample[], lapTimeS: number | null = null): number {
  if (state.mode === 'time') return lapTimeS !== null && state.value > lapTimeS ? lapTimeS : state.value;
  return timeAtDistance(position, state.value) ?? Number.NaN;
}

/** In time mode, whether the car has completed its lap and waits at the line (spec: "Finished car"). Never in distance mode. */
export const carFinished = (state: Readonly<PlaybackState>, lapTimeS: number | null) =>
  state.mode === 'time' && lapTimeS !== null && state.value >= lapTimeS;

/**
 * What the slider and the clock run over: 0 to the longest selected lap in time mode, 0 to the track length in
 * distance mode, and the first selected lap whose trace has loaded, which paces distance mode and anchors mode
 * switches.
 */
export type Timeline = { durationS: number; lengthM: number; reference: { position: readonly PositionSample[]; lapTimeS: number | null } | null };

export const EMPTY_TIMELINE: Timeline = { durationS: 0, lengthM: 0, reference: null };

export function timelineFor(cars: readonly SceneCar[], lengthM: number): Timeline {
  const first = cars.find(car => car.trace !== null && car.trace.position.length > 0)?.trace ?? null;
  return { durationS: longestLap(cars), lengthM, reference: first ? { position: first.position, lapTimeS: first.lap_time_s } : null };
}

/** The slider's end in a mode. */
export const timelineEnd = (timeline: Timeline, mode: PlaybackMode) => (mode === 'time' ? timeline.durationS : timeline.lengthM);

/** The slider's value as text, for its label and screen readers: "12.4 s" or "1,850 m". */
export function formatPlaybackValue(mode: PlaybackMode, value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (mode === 'time') return `${value.toFixed(1)} s`;
  return `${Math.round(value).toLocaleString('en-US')} m`;
}

/** The longest loaded lap, in seconds: its lap time, or its last position sample when the lap time is missing. */
export function longestLap(cars: readonly SceneCar[]): number {
  let longest = 0;
  for (const car of cars) {
    if (!car.trace) continue;
    longest = Math.max(longest, car.trace.lap_time_s ?? car.trace.position.at(-1)?.t_s ?? 0);
  }
  return longest;
}
