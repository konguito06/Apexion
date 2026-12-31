import { useEffect, useRef, useState } from 'react';
import { createPlaybackClock, type PlaybackClock } from './clock';
import type { PlaybackTime, Timeline } from './playback';

/** Whether the user asked the system for less motion. Read once per comparison. */
export const prefersReducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * The section's playback clock, tied to the page:
 * - it follows the selected laps and the track through `timeline`;
 * - it starts by itself once the first lap has loaded, unless the user prefers reduced motion;
 * - it pauses while the tab is hidden and resumes when it returns (if it was playing), and stops when the section
 *   closes, so nothing runs in the background (spec: "Performance on computers and phones").
 */
export function usePlaybackClock(playback: PlaybackTime, timeline: Timeline, reducedMotion: boolean): PlaybackClock {
  const [clock] = useState(() => createPlaybackClock(playback));
  useEffect(() => () => clock.dispose(), [clock]);
  useEffect(() => { clock.setTimeline(timeline); }, [clock, timeline]);

  const ready = timeline.durationS > 0;
  const autoplayed = useRef(false);
  useEffect(() => {
    if (!ready || reducedMotion || autoplayed.current) return;
    autoplayed.current = true;
    clock.play();
    // Reset when the section closes (or React remounts it in development), so it starts again next time.
    return () => { autoplayed.current = false; };
  }, [clock, ready, reducedMotion]);

  useEffect(() => {
    let resume = false;
    const onVisibility = () => {
      if (document.hidden) {
        if (clock.getStatus().playing) { resume = true; clock.pause(); }
      } else if (resume) {
        resume = false;
        clock.play();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [clock]);

  return clock;
}
