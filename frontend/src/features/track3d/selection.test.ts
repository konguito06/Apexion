import { describe, expect, it } from 'vitest';
import { carColors, carLabel, defaultSelection, isSelectable, isValid, lapForDriver, lapOptionText, nextLap } from './selection';
import { catalogueFixture } from './fixtures';
import type { CatalogueLap, LapCatalogue } from './types';

const lapOf = (driver: string, lap: number) => catalogueFixture.laps.find(row => row.driver === driver && row.lap === lap) as CatalogueLap;

describe('lap validity', () => {
  it('treats deleted, incomplete, pit and untimed laps as invalid', () => {
    expect(isValid(lapOf('VER', 18))).toBe(true);
    expect(isValid(lapOf('LEC', 9))).toBe(false);
    expect(isValid(lapOf('NOR', 18))).toBe(false);
    expect(isValid(lapOf('VER', 1))).toBe(false);
    expect(isValid(lapOf('HAD', 20))).toBe(false);
  });

  it('only rules out incomplete laps from selection', () => {
    expect(isSelectable(lapOf('HAD', 20))).toBe(false);
    expect(isSelectable(lapOf('LEC', 9))).toBe(true);
    expect(isSelectable(lapOf('NOR', 18))).toBe(true);
  });
});

describe('default selection', () => {
  it('picks the two fastest valid laps from different drivers', () => {
    // LEC 9 is faster but deleted; VER 12 is second fastest but the same driver as VER 18.
    expect(defaultSelection(catalogueFixture)).toEqual([{ driver: 'VER', lap: 18 }, { driver: 'NOR', lap: 17 }]);
  });

  it('falls back to a second lap of the same driver when only one driver has valid laps', () => {
    const single: LapCatalogue = { ...catalogueFixture, laps: catalogueFixture.laps.filter(lap => lap.driver === 'VER' || lap.driver === 'HAD' && lap.lap === 20) };
    expect(defaultSelection(single)).toEqual([{ driver: 'VER', lap: 18 }, { driver: 'VER', lap: 12 }]);
  });

  it('returns fewer than two laps when the session has no more complete laps', () => {
    const empty: LapCatalogue = { ...catalogueFixture, laps: [lapOf('HAD', 20)], fastest: null };
    expect(defaultSelection(empty)).toEqual([]);
  });
});

describe('adding and changing laps', () => {
  it('adds the fastest valid lap of a driver not yet shown', () => {
    expect(nextLap(catalogueFixture, [{ driver: 'VER', lap: 18 }, { driver: 'NOR', lap: 17 }])).toEqual({ driver: 'LEC', lap: 16 });
  });

  it("switches a car to the new driver's fastest valid lap that is not already chosen", () => {
    expect(lapForDriver(catalogueFixture, 'VER', [])).toEqual({ driver: 'VER', lap: 18 });
    expect(lapForDriver(catalogueFixture, 'VER', [{ driver: 'VER', lap: 18 }])).toEqual({ driver: 'VER', lap: 12 });
    expect(lapForDriver(catalogueFixture, 'HAD', [{ driver: 'HAD', lap: 17 }])).toBeUndefined();
  });
});

describe('labels and colours', () => {
  it('describes a lap with its time, phase and labels', () => {
    expect(lapOptionText(lapOf('VER', 18))).toBe('Lap 18 · 1:28.100 · Q3 · Fastest · Personal best');
    expect(lapOptionText(lapOf('HAD', 20))).toBe('Lap 20 · No time · Q3 · Incomplete');
    expect(carLabel({ driver: 'NOR', lap: 17 })).toBe('NOR · L17');
  });

  it('uses team colours and keeps team-mates and repeated drivers distinct', () => {
    const [ver, nor] = carColors(catalogueFixture, [{ driver: 'VER', lap: 18 }, { driver: 'NOR', lap: 17 }]);
    expect(ver).toBe('#3671c6');
    expect(nor).toBe('#ff8000');
    const teamMates = carColors(catalogueFixture, [{ driver: 'VER', lap: 18 }, { driver: 'HAD', lap: 17 }]);
    expect(teamMates[0]).toBe('#3671c6');
    expect(teamMates[1]).not.toBe(teamMates[0]);
    const sameDriver = carColors(catalogueFixture, [{ driver: 'VER', lap: 18 }, { driver: 'VER', lap: 12 }, { driver: 'HAD', lap: 17 }]);
    expect(new Set(sameDriver).size).toBe(3);
  });
});
