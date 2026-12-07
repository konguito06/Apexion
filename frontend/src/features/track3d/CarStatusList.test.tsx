import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { CarStatusList, type CarStatus } from './CarStatusList';

afterEach(cleanup);

const status = (label: string, visibility: CarStatus['visibility'], finishedLapS: number | null = null): CarStatus => ({ key: label, label, color: '#3671c6', visibility, finishedLapS });

describe('CarStatusList', () => {
  it('names each hidden car and why, and leaves shown cars out', () => {
    render(<CarStatusList statuses={[status('VER · L18', 'shown'), status('NOR · L12', 'no_data'), status('LEC · L30', 'pit_lane')]}/>);
    const list = screen.getByRole('list', { name: 'Cars hidden or finished' });
    const items = within(list).getAllByRole('listitem').map(item => item.textContent);
    expect(items).toEqual(['NOR · L12: no data', 'LEC · L30: in pit lane']);
  });

  it('names a car waiting at the line with its lap time (time mode, finished lap)', () => {
    render(<CarStatusList statuses={[status('VER · L18', 'shown', 88.1), status('NOR · L12', 'shown')]}/>);
    const items = within(screen.getByRole('list', { name: 'Cars hidden or finished' })).getAllByRole('listitem').map(item => item.textContent);
    expect(items).toEqual(['VER · L18: finished in 1:28.100']);
  });

  it('stays in the page while every car is shown, so later changes are announced', () => {
    render(<CarStatusList statuses={[status('VER · L18', 'shown')]}/>);
    const list = screen.getByRole('list', { name: 'Cars hidden or finished' });
    expect(list.getAttribute('aria-live')).toBe('polite');
    expect(within(list).queryAllByRole('listitem')).toHaveLength(0);
  });
});
