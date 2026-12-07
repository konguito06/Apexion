// The play/pause clock that drives `PlaybackTime` (design D8: playback state in refs, no React state per frame).
// Pure: no React and no three.js. Real time comes from an injected frame scheduler (requestAnimationFrame in the app,
// a hand-driven fake in tests), so the clock logic is tested without timers.
//
// Behaviour (track-3d-viewer spec, "Playback and slider"):
// - play/pause, at 0.25×, 0.5×, 1×, 2× or 4×;
// - in time mode the value is seconds from each lap's start; in distance mode it is metres along the lap, advanced at
//   the pace of the first selected lap (its own time runs at the playback speed and the value follows its distance);
// - switching modes keeps the first selected car where it is (`convertValue`);
// - playback stops at the end of the slider; playing again from the end starts over from 0 (no looping, so a
//   finished comparison stays on screen until the user asks for more);
// - one frame advances at most 0.1 s of real time, so a stalled tab doesn't jump the cars ahead.
import { convertValue, distanceAtTime, EMPTY_TIMELINE, referenceTimeAt, timelineEnd, type PlaybackMode, type PlaybackTime, type Timeline } from './playback';

export const PLAYBACK_SPEEDS = [0.25, 0.5, 1, 2, 4] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];
export const DEFAULT_SPEED: PlaybackSpeed = 1;

/** How far the arrow keys move the slider in each mode (spec: 1 s in time mode, 50 m in distance mode). */
export const STEP: Record<PlaybackMode, number> = { time: 1, distance: 50 };

/** The most real time one frame may advance, in seconds. */
export const MAX_FRAME_S = 0.1;

/** Something that calls back on the next frame with a timestamp in milliseconds, like requestAnimationFrame. */
export type FrameScheduler = { request(callback: (nowMs: number) => void): number; cancel(handle: number): void };

export const animationFrames: FrameScheduler = {
  request: callback => requestAnimationFrame(callback),
  cancel: handle => cancelAnimationFrame(handle),
};

/** What the controls show. A new object on every change, and only then (for useSyncExternalStore). */
export type ClockStatus = { playing: boolean; speed: PlaybackSpeed; mode: PlaybackMode; /** The slider's end in the current mode. */ end: number };

export type PlaybackClock = {
  readonly playback: PlaybackTime;
  getStatus(): ClockStatus;
  /** Status changes only (play, pause, speed, mode, end): never once per frame. */
  subscribe(listener: () => void): () => void;
  play(): void;
  pause(): void;
  toggle(): void;
  setSpeed(speed: PlaybackSpeed): void;
  slower(): void;
  faster(): void;
  /** Move to `value` in the current mode, clamped to the slider. */
  seek(value: number): void;
  /** One arrow-key step back (-1) or forward (1). */
  step(direction: -1 | 1): void;
  home(): void;
  end(): void;
  /** Switch between time and distance, keeping the first selected car in place. */
  setMode(mode: PlaybackMode): void;
  /** The laps or the track changed: the slider's end moves and the value is kept inside it. */
  setTimeline(timeline: Timeline): void;
  /** Stop and cancel the pending frame (the section closed). The clock can be played again afterwards. */
  dispose(): void;
};

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

export function createPlaybackClock(playback: PlaybackTime, scheduler: FrameScheduler = animationFrames): PlaybackClock {
  let timeline: Timeline = EMPTY_TIMELINE;
  let status: ClockStatus = { playing: false, speed: DEFAULT_SPEED, mode: playback.state.mode, end: 0 };
  let handle: number | null = null;
  let last: number | null = null;
  // Distance mode: the first lap's own time, and the distance it was last turned into. Kept while playing, so a lap
  // that stands still for a moment (a standing start) doesn't hold playback back; recomputed after any other change.
  let referenceTime = Number.NaN;
  let referenceFor = Number.NaN;
  const listeners = new Set<() => void>();

  const update = (patch: Partial<ClockStatus>) => {
    const next = { ...status, ...patch };
    if (next.playing === status.playing && next.speed === status.speed && next.mode === status.mode && next.end === status.end) return;
    status = next;
    listeners.forEach(listener => listener());
  };
  const endValue = () => timelineEnd(timeline, playback.state.mode);
  const cancelFrame = () => {
    if (handle !== null) scheduler.cancel(handle);
    handle = null;
    last = null;
  };

  const pause = () => { cancelFrame(); update({ playing: false }); };

  const nextDistance = (seconds: number) => {
    const { value } = playback.state;
    const reference = timeline.reference;
    if (!reference || reference.position.length === 0) return value + seconds * (timeline.lengthM / timeline.durationS);
    if (value !== referenceFor || !Number.isFinite(referenceTime)) referenceTime = referenceTimeAt(reference.position, value);
    referenceTime += seconds;
    // Past the lap's last sample there is nothing left to pace by: run to the end of the slider.
    if (referenceTime >= reference.position[reference.position.length - 1].t_s) return Infinity;
    return Math.max(value, distanceAtTime(reference.position, referenceTime));
  };

  const advance = (seconds: number) => {
    const end = endValue();
    const next = playback.state.mode === 'distance' ? nextDistance(seconds) : playback.state.value + seconds;
    if (next >= end) { playback.set(end); pause(); return; }
    playback.set(next);
    referenceFor = next;
  };

  const tick = (now: number) => {
    handle = null;
    if (!status.playing) return;
    const elapsed = last === null ? 0 : clamp((now - last) / 1000, 0, MAX_FRAME_S);
    last = now;
    advance(elapsed * status.speed);
    if (status.playing) handle = scheduler.request(tick);
  };

  const play = () => {
    const end = endValue();
    if (!(end > 0)) return;
    if (playback.state.value >= end) playback.set(0);
    if (status.playing) return;
    update({ playing: true });
    last = null;
    handle = scheduler.request(tick);
  };

  const seek = (value: number) => {
    if (!Number.isFinite(value)) return;
    playback.set(clamp(value, 0, endValue()));
  };

  const shiftSpeed = (direction: -1 | 1) => {
    const index = PLAYBACK_SPEEDS.indexOf(status.speed);
    update({ speed: PLAYBACK_SPEEDS[clamp(index + direction, 0, PLAYBACK_SPEEDS.length - 1)] });
  };

  return {
    playback,
    getStatus: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    play,
    pause,
    toggle: () => (status.playing ? pause() : play()),
    setSpeed: speed => update({ speed }),
    slower: () => shiftSpeed(-1),
    faster: () => shiftSpeed(1),
    seek,
    step: direction => seek(playback.state.value + direction * STEP[playback.state.mode]),
    home: () => seek(0),
    end: () => { seek(endValue()); pause(); },
    setMode(mode) {
      const { value, mode: from } = playback.state;
      if (mode === from) return;
      playback.set(convertValue(value, from, mode, timeline), mode);
      referenceFor = Number.NaN;
      update({ mode, end: endValue() });
    },
    setTimeline(next) {
      timeline = next;
      referenceFor = Number.NaN;
      const end = endValue();
      if (playback.state.value > end) playback.set(Math.max(end, 0));
      update({ end });
      if (!(end > 0)) pause();
    },
    dispose: pause,
  };
}
