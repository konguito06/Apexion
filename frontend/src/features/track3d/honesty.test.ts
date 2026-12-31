import { describe, expect, it } from 'vitest';
import { sceneLabel } from './honesty';

describe('sceneLabel', () => {
  it('names the circuit, or leaves it unnamed when the source does', () => {
    expect(sceneLabel('Example Oval')).toBe('3D view of Example Oval');
    expect(sceneLabel(null)).toBe('3D view of the circuit');
  });
});
