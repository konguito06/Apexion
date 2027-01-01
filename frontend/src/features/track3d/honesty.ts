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

/**
 * The car model's credit. Its licence (CC BY 4.0) asks for the credit wherever the model is shown, with links to the
 * model and the licence and a note of the changes made. public/models/CREDITS.md has the details.
 */
export const CAR_MODEL_CREDIT = {
  title: 'Formula 1 2022 Car',
  titleUrl: 'https://sketchfab.com/3d-models/formula-1-2022-car-65dcd974798f4f03be5cdf4f79e228d8',
  author: 'luis.adrian.villagrana',
  authorUrl: 'https://sketchfab.com/luis.adrian.villagrana',
  licence: 'CC-BY-4.0',
  licenceUrl: 'http://creativecommons.org/licenses/by/4.0/',
  /** What the car is in the view, and what was changed (CC BY asks for changes to be indicated). */
  note: 'The same unbranded car for every lap, painted in the lap\'s colour.',
  changes: 'Converted, scaled, renamed, re-coloured and its wheels split for Apexion.',
} as const;

/** The credit line exactly as the model's licence file words it. */
export const CAR_MODEL_CREDIT_LINE = `This work is based on "${CAR_MODEL_CREDIT.title}" (${CAR_MODEL_CREDIT.titleUrl}) by ${CAR_MODEL_CREDIT.author} (${CAR_MODEL_CREDIT.authorUrl}) licensed under ${CAR_MODEL_CREDIT.licence} (${CAR_MODEL_CREDIT.licenceUrl})`;

/** The 3D view's accessible name. A circuit the source doesn't name is left unnamed. */
export const sceneLabel = (circuitName: string | null) => `3D view of ${circuitName ?? 'the circuit'}`;
