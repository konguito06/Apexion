import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createPlaybackTime, type Timeline } from './playback';
import { usePlaybackClock } from './usePlaybackClock';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const loaded: Timeline = { durationS: 90, lengthM: 5000, reference: null };
const empty: Timeline = { durationS: 0, lengthM: 5000, reference: null };

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('usePlaybackClock', () => {
  it('starts by itself once a lap has loaded', () => {
    const playback = createPlaybackTime();
    const { result, rerender } = renderHook(({ timeline }) => usePlaybackClock(playback, timeline, false), { initialProps: { timeline: empty } });
    expect(result.current.getStatus().playing).toBe(false);
    rerender({ timeline: loaded });
    expect(result.current.getStatus().playing).toBe(true);
  });

  it('does not start by itself when the user prefers reduced motion', () => {
    const playback = createPlaybackTime();
    const { result } = renderHook(() => usePlaybackClock(playback, loaded, true));
    expect(result.current.getStatus().playing).toBe(false);
    act(() => result.current.play());
    expect(result.current.getStatus().playing).toBe(true);
  });

  it('does not start again after the user paused it', () => {
    const playback = createPlaybackTime();
    const { result, rerender } = renderHook(({ timeline }) => usePlaybackClock(playback, timeline, false), { initialProps: { timeline: loaded } });
    act(() => result.current.pause());
    rerender({ timeline: { ...loaded, durationS: 92 } });
    expect(result.current.getStatus().playing).toBe(false);
  });

  it('pauses while the tab is hidden and resumes when it returns', () => {
    const playback = createPlaybackTime();
    const { result } = renderHook(() => usePlaybackClock(playback, loaded, false));
    act(() => setHidden(true));
    expect(result.current.getStatus().playing).toBe(false);
    act(() => setHidden(false));
    expect(result.current.getStatus().playing).toBe(true);
  });

  it('stays paused when the tab returns if it was paused before', () => {
    const playback = createPlaybackTime();
    const { result } = renderHook(() => usePlaybackClock(playback, loaded, true));
    act(() => setHidden(true));
    act(() => setHidden(false));
    expect(result.current.getStatus().playing).toBe(false);
  });

  it('stops when the section closes', () => {
    const playback = createPlaybackTime();
    const { result, unmount } = renderHook(() => usePlaybackClock(playback, loaded, false));
    const clock = result.current;
    expect(clock.getStatus().playing).toBe(true);
    unmount();
    expect(clock.getStatus().playing).toBe(false);
  });
});
