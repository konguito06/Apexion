// The moment the cars show, as one small store shared by whatever drives it and the 3D scene, which reads it every
// frame. No React and no three.js, so the section can own it (and its controls, task 8.1) without loading the 3D chunk.
//
// The seam for playback (task 8.1/8.2):
// - the section creates one `PlaybackTime` per comparison with `createPlaybackTime()` and passes it to the scene;
// - a driver (for now the temporary `usePreviewClock`; later the play/pause clock and the slider) calls `set()`;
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
 * The lap time a car shows for the playback state: the value itself in time mode, or the moment the car reached
 * that distance in distance mode (NaN when its samples don't cover it, which the placement shows as "no data").
 */
export function carTime(state: Readonly<PlaybackState>, position: readonly PositionSample[]): number {
  if (state.mode === 'time') return state.value;
  return timeAtDistance(position, state.value) ?? Number.NaN;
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
