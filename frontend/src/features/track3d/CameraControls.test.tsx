import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CameraControls, type CameraControlsProps } from './CameraControls';
import { trackFixture } from './fixtures';
import type { SceneCar } from './types';

afterEach(cleanup);

const car = (key: string, label: string): SceneCar => ({ key, ref: { driver: key, lap: 1 }, label, color: '#fff', trace: null });
const cars = [car('VER|18', 'VER · L18'), car('NOR|17', 'NOR · L17')];

function setup(props: Partial<CameraControlsProps> = {}) {
  const handlers = { onModeChange: vi.fn(), onCornerChange: vi.fn(), onCarChange: vi.fn() };
  render(<CameraControls mode="orbit" corners={trackFixture.corners} cornerIndex={0} cars={cars} carKey="VER|18" {...handlers} {...props}/>);
  return handlers;
}

const select = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement;

describe('CameraControls', () => {
  it('offers orbit, trackside and chase, starting on orbit', () => {
    const { onModeChange } = setup();
    expect([...select('Camera').options].map(option => option.textContent)).toEqual(['Orbit', 'Trackside', 'Chase']);
    expect(select('Camera').value).toBe('orbit');
    fireEvent.change(select('Camera'), { target: { value: 'chase' } });
    expect(onModeChange).toHaveBeenCalledWith('chase');
  });

  it('asks for a corner only in trackside', () => {
    setup();
    expect(screen.queryByRole('combobox', { name: 'Trackside corner' })).toBeNull();
    cleanup();
    const { onCornerChange } = setup({ mode: 'trackside' });
    expect([...select('Trackside corner').options].map(option => option.textContent)).toEqual(['Turn 1', 'Turn 2']);
    fireEvent.change(select('Trackside corner'), { target: { value: '1' } });
    expect(onCornerChange).toHaveBeenCalledWith(1);
  });

  it('disables trackside when the track has no corners', () => {
    setup({ corners: [] });
    const trackside = [...select('Camera').options].find(option => option.value === 'trackside')!;
    expect(trackside.disabled).toBe(true);
    expect(trackside.textContent).toBe('Trackside (no corner data)');
  });

  it('chooses the car to follow among the selected laps', () => {
    const { onCarChange } = setup();
    expect([...select('Car to follow').options].map(option => option.textContent)).toEqual(['VER · L18', 'NOR · L17']);
    expect(select('Car to follow').value).toBe('VER|18');
    fireEvent.change(select('Car to follow'), { target: { value: 'NOR|17' } });
    expect(onCarChange).toHaveBeenCalledWith('NOR|17');
  });
});
