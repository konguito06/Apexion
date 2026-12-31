// Honesty text for 3D Track, kept in one place so the section and About / Methodology can't drift apart (design D14).
// Plain strings with no 3D imports, so any part of the app can use them without loading the 3D chunk.

/** Parts of the 3D view that are decoration, not measured data. */
export const DECORATIVE_ELEMENTS = [
  'front-wheel steering, turned from the track curvature',
  'kerbs, placed from corner positions',
  'the track width, a nominal 12 m',
  'grass and sky',
] as const;

export const DECORATIVE_NOTE = `Decoration, not measured: ${DECORATIVE_ELEMENTS.join('; ')}.`;

/** The 3D view's accessible name. A circuit the source doesn't name is left unnamed. */
export const sceneLabel = (circuitName: string | null) => `3D view of ${circuitName ?? 'the circuit'}`;
