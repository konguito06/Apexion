import { describe, expect, it } from 'vitest';
import { kerbOffsets, kerbRange, kerbSpans } from './kerbs';
import { trackFixture } from './fixtures';
import type { Corner } from './types';

const corner = (number: number, distance_m: number, side: Corner['side'], letter = ''): Corner =>
  ({ number, letter, x: 0, y: 0, z: 0, distance_m, angle_deg: 0, side });

const LENGTH = 5000;

describe('kerbSpans', () => {
  it('runs 30 m either side of each corner, on its inside', () => {
    expect(kerbSpans([corner(1, 400, 'right'), corner(2, 1200, 'left')], LENGTH)).toEqual([
      { corners: ['1'], side: 'right', start_m: 370, end_m: 430, wraps: false },
      { corners: ['2'], side: 'left', start_m: 1170, end_m: 1230, wraps: false },
    ]);
  });

  it('wraps a kerb that starts before the line', () => {
    expect(kerbSpans([corner(1, 10, 'right')], LENGTH)).toEqual([{ corners: ['1'], side: 'right', start_m: 4980, end_m: 40, wraps: true }]);
  });

  it('wraps a kerb that ends after the line', () => {
    const [kerb] = kerbSpans([corner(18, 4990, 'left')], LENGTH);
    expect(kerb).toEqual({ corners: ['18'], side: 'left', start_m: 4960, end_m: 20, wraps: true });
    expect(kerbRange(kerb, LENGTH)).toEqual([4960, 5020]);
  });

  it('ends exactly at the line without wrapping', () => {
    expect(kerbSpans([corner(9, 4970, 'left')], LENGTH)).toEqual([{ corners: ['9'], side: 'left', start_m: 4940, end_m: 5000, wraps: false }]);
  });

  it('merges overlapping kerbs on the same side, not on opposite sides', () => {
    const spans = kerbSpans([corner(3, 1000, 'right'), corner(4, 1040, 'right'), corner(5, 1050, 'left', 'a')], LENGTH);
    expect(spans).toEqual([
      { corners: ['3', '4'], side: 'right', start_m: 970, end_m: 1070, wraps: false },
      { corners: ['5a'], side: 'left', start_m: 1020, end_m: 1080, wraps: false },
    ]);
  });

  it('merges kerbs that overlap across the line', () => {
    expect(kerbSpans([corner(1, 15, 'left'), corner(17, 4975, 'left')], LENGTH)).toEqual([
      { corners: ['17', '1'], side: 'left', start_m: 4945, end_m: 45, wraps: true },
    ]);
  });

  it('covers the whole lap at most once on a tiny track', () => {
    expect(kerbSpans([corner(1, 20, 'left'), corner(2, 60, 'left')], 100)).toEqual([
      { corners: ['2', '1'], side: 'left', start_m: 0, end_m: 100, wraps: false },
    ]);
  });

  it('draws nothing without corners or a length', () => {
    expect(kerbSpans([], LENGTH)).toEqual([]);
    expect(kerbSpans([corner(1, 100, 'left')], 0)).toEqual([]);
  });

  it('follows the fixture track', () => {
    const spans = kerbSpans(trackFixture.corners, trackFixture.length_m);
    expect(spans.map(span => [span.corners, span.side])).toEqual([[['1'], 'left'], [['2'], 'left']]);
    expect(spans[0].start_m).toBeCloseTo(127.08, 6);
  });
});

describe('kerbOffsets', () => {
  it('puts a 1 m strip just outside the tarmac edge on the inside of the bend', () => {
    expect(kerbOffsets('left', 12)).toEqual({ left: 7, right: 6 });
    expect(kerbOffsets('right', 12)).toEqual({ left: -6, right: -7 });
  });
});
