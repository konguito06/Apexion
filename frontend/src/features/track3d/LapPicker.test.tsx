import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { LapPicker } from './LapPicker';
import { carColors } from './selection';
import { catalogueFixture } from './fixtures';
import type { LapCatalogue, LapRef } from './types';

afterEach(cleanup);

function Harness({ initial, catalogue = catalogueFixture }: { initial: LapRef[]; catalogue?: LapCatalogue }) {
  const [selection, setSelection] = useState(initial);
  return <LapPicker catalogue={catalogue} selection={selection} colors={carColors(catalogue, selection)} onChange={setSelection}/>;
}

const defaults: LapRef[] = [{ driver: 'VER', lap: 18 }, { driver: 'NOR', lap: 17 }];
const slotColor = (name: RegExp) => (screen.getByRole('group', { name }) as HTMLElement).style.getPropertyValue('--slot');

describe('LapPicker', () => {
  it('shows each car with its label, lap time and lap labels', () => {
    render(<Harness initial={defaults}/>);
    const first = screen.getByRole('group', { name: 'Car 1: VER · L18' });
    expect(within(first).getByText('1:28.100')).toBeTruthy();
    expect(within(first).getByRole('list', { name: 'Car 1 lap labels' }).textContent).toContain('Fastest');
    expect((screen.getByRole('combobox', { name: 'Car 2 lap' }) as HTMLSelectElement).value).toBe('17');
  });

  it('disables incomplete laps', () => {
    render(<Harness initial={[{ driver: 'VER', lap: 18 }, { driver: 'HAD', lap: 17 }]}/>);
    const incomplete = within(screen.getByRole('combobox', { name: 'Car 2 lap' })).getByRole('option', { name: /Lap 20 .*Incomplete/ }) as HTMLOptionElement;
    expect(incomplete.disabled).toBe(true);
    expect((within(screen.getByRole('combobox', { name: 'Car 2 lap' })).getByRole('option', { name: /Lap 17/ }) as HTMLOptionElement).disabled).toBe(false);
  });

  it('keeps between two and four laps', () => {
    render(<Harness initial={defaults}/>);
    expect((screen.getByRole('button', { name: /Remove car 1/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Add a lap/ }));
    expect(screen.getByRole('group', { name: 'Car 3: LEC · L16' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Add a lap/ }));
    expect(screen.getAllByRole('group')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /Add a lap/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Remove car 4/ }));
    expect(screen.getAllByRole('group')).toHaveLength(3);
    expect((screen.getByRole('button', { name: /Remove car 1/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("switches a car to the new driver's fastest valid lap", () => {
    render(<Harness initial={defaults}/>);
    fireEvent.change(screen.getByRole('combobox', { name: 'Car 2 driver' }), { target: { value: 'LEC' } });
    // LEC 9 is quicker but deleted, so lap 16 is chosen.
    expect(screen.getByRole('group', { name: 'Car 2: LEC · L16' })).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Car 2 lap' }), { target: { value: '9' } });
    expect(screen.getByRole('group', { name: 'Car 2: LEC · L9' })).toBeTruthy();
  });

  it('gives team-mates different colours and labels', () => {
    render(<Harness initial={defaults}/>);
    fireEvent.change(screen.getByRole('combobox', { name: 'Car 2 driver' }), { target: { value: 'HAD' } });
    expect(screen.getByRole('group', { name: 'Car 2: HAD · L17' })).toBeTruthy();
    expect(slotColor(/Car 1/)).toBe('#3671c6');
    expect(slotColor(/Car 2/)).not.toBe(slotColor(/Car 1/));
  });

  it('marks a lap chosen by another car as unavailable', () => {
    render(<Harness initial={[{ driver: 'VER', lap: 18 }, { driver: 'VER', lap: 12 }]}/>);
    const option = within(screen.getByRole('combobox', { name: 'Car 2 lap' })).getByRole('option', { name: /Lap 18 .*already chosen/ }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
  });

  it('shows only the code of a driver the source does not name', () => {
    // A car with laps but no driver entry has no name, team or team colour.
    const catalogue: LapCatalogue = { ...catalogueFixture, drivers: catalogueFixture.drivers.map(driver => (driver.code === 'VER' || driver.code === 'HAD' ? { ...driver, name: null, team: null, team_color: null } : driver)) };
    render(<Harness catalogue={catalogue} initial={[{ driver: 'VER', lap: 18 }, { driver: 'HAD', lap: 17 }]}/>);
    const options = within(screen.getByRole('combobox', { name: 'Car 1 driver' })).getAllByRole('option').map(option => option.textContent);
    expect(options).toEqual(['VER', 'HAD · no lap left', 'NOR · Lando Norris', 'LEC · Charles Leclerc']);
    expect(slotColor(/Car 1/)).not.toBe(slotColor(/Car 2/));
  });
});
