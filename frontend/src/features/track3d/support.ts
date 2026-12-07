/** First season with OpenF1 position data, which 3D Track is built from. */
export const TRACK3D_FIRST_SEASON = 2023;

export type Track3DSupport =
  | { supported: true }
  | { supported: false; reason: 'no-session' | 'season' | 'practice'; message: string };

const practice = /^(practice|fp\s*\d)/i;

/**
 * Whether 3D Track can show the selected session. Kept free of React and of the 3D stack so the
 * navigation and Telemetry Lab's "View in 3D" can explain the same reasons without loading the section.
 */
export function track3dSupport(year: number, event: string, session: string): Track3DSupport {
  if (!event || !session) return { supported: false, reason: 'no-session', message: 'Select a Grand Prix and a session to compare laps in 3D.' };
  if (year < TRACK3D_FIRST_SEASON) {
    return { supported: false, reason: 'season', message: `3D Track covers ${TRACK3D_FIRST_SEASON} onwards, because the OpenF1 position data it is built from starts that season. Choose a later season; the rest of the workspace still works for ${year}.` };
  }
  if (practice.test(session.trim())) {
    return { supported: false, reason: 'practice', message: 'Practice sessions are not supported yet in 3D Track. Choose qualifying, a sprint or the race.' };
  }
  return { supported: true };
}
