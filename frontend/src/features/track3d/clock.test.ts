import { describe, expect, it, vi } from 'vitest';
import { createPlaybackClock, MAX_FRAME_S, PLAYBACK_SPEEDS, type FrameScheduler } from './clock';
import { createPlaybackTime, type Timeline } from './playback';
import type { PositionSample } from './types';

/** A frame scheduler driven by hand: `frame(ms)` runs the pending callback with that timestamp. */
function fakeFrames() {
  let pending: ((now: number) => void) | null = null;
  let handles = 0;
  const scheduler: FrameScheduler = {
    request: callback => { pending = callback; handles += 1; return handles; },
    cancel: () => { pending = null; },
  };
  return {
    scheduler,
    get pending() { return pending !== null; },
    frame(now: number) { const callback = pending; pending = null; callback?.(now); },
    /** Frames every `stepMs` from `start` to `end` milliseconds. */
    run(start: number, end: number, stepMs = 16) { for (let now = start; now <= end; now += stepMs) this.frame(now); },
  };
}

const timeline = (durationS: number, lengthM = 5000): Timeline => ({ durationS, lengthM, reference: null });

function setup(durationS = 90) {
  const frames = fakeFrames();
  const playback = createPlaybackTime();
  const clock = createPlaybackClock(playback, frames.scheduler);
  clock.setTimeline(timeline(durationS));
  return { frames, playback, clock };
}

describe('createPlaybackClock', () => {
  it('advances the playback time with real time while playing, and holds it when paused', () => {
    const { frames, playback, clock } = setup();
    clock.play();
    expect(clock.getStatus().playing).toBe(true);
    frames.frame(1000); // first frame only sets the time base
    expect(playback.state.value).toBe(0);
    frames.frame(1050);
    frames.frame(1100);
    expect(playback.state.value).toBeCloseTo(0.1, 9);
    clock.pause();
    expect(frames.pending).toBe(false);
    expect(clock.getStatus().playing).toBe(false);
    expect(playback.state.value).toBeCloseTo(0.1, 9);
  });

  it('plays at each speed from 0.25× to 4×', () => {
    for (const speed of PLAYBACK_SPEEDS) {
      const { frames, playback, clock } = setup();
      clock.setSpeed(speed);
      clock.play();
      frames.run(0, 1000, 50); // one second of real time
      expect(playback.state.value).toBeCloseTo(speed, 6);
    }
  });

  it('steps the speed with slower and faster, stopping at 0.25× and 4×', () => {
    const { clock } = setup();
    expect(clock.getStatus().speed).toBe(1);
    clock.faster(); expect(clock.getStatus().speed).toBe(2);
    clock.faster(); clock.faster(); expect(clock.getStatus().speed).toBe(4);
    clock.slower(); clock.slower(); clock.slower(); clock.slower(); clock.slower();
    expect(clock.getStatus().speed).toBe(0.25);
  });

  it('never advances more than 0.1 s of real time in one frame, so a stalled tab does not jump ahead', () => {
    const { frames, playback, clock } = setup();
    clock.play();
    frames.frame(0);
    frames.frame(5000);
    expect(playback.state.value).toBeCloseTo(MAX_FRAME_S, 9);
  });

  it('stops at the end of the longest lap, and playing again starts over', () => {
    const { frames, playback, clock } = setup(1);
    clock.setSpeed(4);
    clock.play();
    frames.run(0, 1000, 50);
    expect(playback.state.value).toBe(1);
    expect(clock.getStatus().playing).toBe(false);
    expect(frames.pending).toBe(false);
    clock.play();
    expect(playback.state.value).toBe(0);
    expect(clock.getStatus().playing).toBe(true);
  });

  it('seeks within the slider, steps 1 s in time mode, and jumps with Home and End', () => {
    const { playback, clock } = setup(90);
    clock.seek(40);
    expect(playback.state.value).toBe(40);
    clock.step(1);
    expect(playback.state.value).toBe(41);
    clock.step(-1); clock.step(-1);
    expect(playback.state.value).toBe(39);
    clock.seek(500);
    expect(playback.state.value).toBe(90);
    clock.seek(-3);
    expect(playback.state.value).toBe(0);
    clock.play();
    clock.end();
    expect(playback.state.value).toBe(90);
    expect(clock.getStatus().playing).toBe(false);
    clock.home();
    expect(playback.state.value).toBe(0);
  });

  it('steps 50 m in distance mode', () => {
    const frames = fakeFrames();
    const playback = createPlaybackTime({ mode: 'distance', value: 1000 });
    const clock = createPlaybackClock(playback, frames.scheduler);
    clock.setTimeline(timeline(90, 5000));
    clock.step(1);
    expect(playback.state.value).toBe(1050);
    clock.step(-1); clock.step(-1);
    expect(playback.state.value).toBe(950);
  });

  it('does not play without a loaded lap, and stops when the laps go away', () => {
    const { frames, clock } = setup(0);
    clock.play();
    expect(clock.getStatus().playing).toBe(false);
    clock.setTimeline(timeline(90));
    clock.play();
    expect(clock.getStatus().playing).toBe(true);
    clock.setTimeline(timeline(0));
    expect(clock.getStatus().playing).toBe(false);
    expect(frames.pending).toBe(false);
  });

  it('keeps the value inside a shorter slider when the longest lap is removed', () => {
    const { playback, clock } = setup(92);
    clock.seek(91);
    clock.setTimeline(timeline(88));
    expect(playback.state.value).toBe(88);
    expect(clock.getStatus().end).toBe(88);
  });

  it('reports status changes only, never per frame', () => {
    const { frames, clock } = setup();
    const listener = vi.fn();
    clock.subscribe(listener);
    clock.play();
    frames.run(0, 500);
    expect(listener).toHaveBeenCalledTimes(1);
    const status = clock.getStatus();
    clock.toggle();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(clock.getStatus()).not.toBe(status);
    clock.pause(); // already paused: no change
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('stops and cancels its frame on dispose (the section closed)', () => {
    const { frames, clock } = setup();
    clock.play();
    clock.dispose();
    expect(frames.pending).toBe(false);
    expect(clock.getStatus().playing).toBe(false);
  });
});

const sample = (t_s: number, distance_m: number): PositionSample => ({ t_s, x: 0, y: 0, z: 0, distance_m, pit_lane: false });

describe('createPlaybackClock in distance mode', () => {
  // The first lap: 10 m/s for 10 s, then 20 m/s, then 30 m/s; a 600 m track, laps up to 32 s long.
  const reference = [sample(-2, -20), sample(0, 0), sample(10, 100), sample(20, 300), sample(30, 600), sample(32, 660)];
  const distanceTimeline: Timeline = { durationS: 32, lengthM: 600, reference: { position: reference, lapTimeS: 30 } };

  function setupDistance(position = reference) {
    const frames = fakeFrames();
    const playback = createPlaybackTime();
    const clock = createPlaybackClock(playback, frames.scheduler);
    clock.setTimeline({ ...distanceTimeline, reference: { position, lapTimeS: 30 } });
    return { frames, playback, clock };
  }

  it('advances at the pace of the first selected lap', () => {
    const { frames, playback, clock } = setupDistance();
    clock.setMode('distance');
    expect(clock.getStatus()).toMatchObject({ mode: 'distance', end: 600 });
    clock.play();
    frames.run(0, 10_000, 50); // 10 s at 1×: the first lap covered 100 m
    expect(playback.state.value).toBeCloseTo(100, 6);
    frames.run(10_050, 15_000, 50); // 5 s more at 20 m/s
    expect(playback.state.value).toBeCloseTo(200, 6);
  });

  it('keeps going through a moment where the first lap stands still', () => {
    const { frames, playback, clock } = setupDistance([sample(0, 0), sample(10, 100), sample(15, 100), sample(25, 600)]);
    clock.setMode('distance');
    clock.seek(100);
    clock.play();
    frames.run(0, 5_000, 50); // standing still for 5 s
    expect(playback.state.value).toBeCloseTo(100, 6);
    frames.run(5_050, 7_000, 50); // then 50 m/s
    expect(playback.state.value).toBeCloseTo(200, 6);
  });

  it('stops at the end of the track', () => {
    const { frames, playback, clock } = setupDistance();
    clock.setMode('distance');
    clock.seek(590);
    clock.setSpeed(4);
    clock.play();
    frames.run(0, 2_000, 50);
    expect(playback.state.value).toBe(600);
    expect(clock.getStatus().playing).toBe(false);
  });

  it('keeps the first car in place when switching modes', () => {
    const { playback, clock } = setupDistance();
    clock.seek(15);
    clock.setMode('distance');
    expect(playback.state).toEqual({ mode: 'distance', value: 200 });
    clock.seek(450);
    clock.setMode('time');
    expect(playback.state.mode).toBe('time');
    expect(playback.state.value).toBeCloseTo(25, 9);
    expect(clock.getStatus()).toMatchObject({ mode: 'time', end: 32 });
  });

  it('puts a finished first car at the line when switching to distance', () => {
    const { playback, clock } = setupDistance();
    clock.seek(31.5); // the first lap ended at 30 s and waits at the line
    clock.setMode('distance');
    expect(playback.state.value).toBe(600);
  });
});
