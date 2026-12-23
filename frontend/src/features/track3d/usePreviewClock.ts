import { useEffect } from 'react';
import type { PlaybackTime } from './playback';

/** The longest step one tick may take, so returning to a hidden tab doesn't jump the cars ahead. */
const MAX_STEP_S = 0.1;

/**
 * TEMPORARY, until task 8.1's playback clock replaces it: loops the playback time from 0 to `durationS` at 1×, so
 * the cars can be seen moving before the controls exist. When the user prefers reduced motion it doesn't start, and
 * the cars stay at the line. requestAnimationFrame stops while the tab is hidden; unmounting stops the loop.
 */
export function usePreviewClock(playback: PlaybackTime, durationS: number): void {
  useEffect(() => {
    if (!(durationS > 0) || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    let last: number | null = null;
    let time = playback.state.value;
    const tick = (now: number) => {
      if (last !== null) time = (time + Math.min((now - last) / 1000, MAX_STEP_S)) % durationS;
      last = now;
      playback.set(time, 'time');
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playback, durationS]);
}
