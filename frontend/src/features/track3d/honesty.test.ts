import { describe, expect, it } from 'vitest';
import credits from '../../../public/models/CREDITS.md?raw';
import { CAR_MODEL_CREDIT, CAR_MODEL_CREDIT_LINE, DECORATIVE_ELEMENTS, sceneLabel } from './honesty';

describe('honesty text', () => {
  it('keeps the front-wheel steering listed as decoration', () => {
    expect(DECORATIVE_ELEMENTS[0]).toBe('front-wheel steering, turned from the track curvature');
  });

  it('words the car model credit exactly as the licence file does', () => {
    expect(CAR_MODEL_CREDIT_LINE).toBe('This work is based on "Formula 1 2022 Car" (https://sketchfab.com/3d-models/formula-1-2022-car-65dcd974798f4f03be5cdf4f79e228d8) by luis.adrian.villagrana (https://sketchfab.com/luis.adrian.villagrana) licensed under CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)');
  });

  it('matches the credits file shipped next to the model', () => {
    expect(credits).toContain(CAR_MODEL_CREDIT_LINE);
    expect(credits).toContain(CAR_MODEL_CREDIT.titleUrl);
    // CC BY asks for the changes to be indicated, in the file and in the app.
    expect(credits).toMatch(/## Changes made for Apexion/);
    expect(CAR_MODEL_CREDIT.changes).toMatch(/scaled, renamed, re-coloured and its wheels split/);
  });
});

describe('sceneLabel', () => {
  it('names the circuit, or leaves it unnamed when the source does', () => {
    expect(sceneLabel('Example Oval')).toBe('3D view of Example Oval');
    expect(sceneLabel(null)).toBe('3D view of the circuit');
  });
});
