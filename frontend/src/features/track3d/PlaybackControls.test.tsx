import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createPlaybackClock, type FrameScheduler } from './clock';
import { createPlaybackTime } from './playback';
import { PlaybackControls } from './PlaybackControls';

afterEach(cleanup);

const idle: FrameScheduler = { request: () => 1, cancel: () => {} };

function setup(durationS = 90.4) {
  const playback = createPlaybackTime();
  const clock = createPlaybackClock(playback, idle);
  clock.setTimeline({ durationS, lengthM: 628.3, reference: null });
  render(<PlaybackControls clock={clock}/>);
  return { playback, clock };
}

describe('PlaybackControls', () => {
  it('plays and pauses from one button whose name follows the state', () => {
    const { clock } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(clock.getStatus().playing).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(clock.getStatus().playing).toBe(false);
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  });

  it('offers the five speeds and follows speed changes from the keyboard shortcuts', () => {
    const { clock } = setup();
    const speed = screen.getByRole('combobox', { name: 'Playback speed' }) as HTMLSelectElement;
    expect([...speed.options].map(option => option.textContent)).toEqual(['0.25×', '0.5×', '1×', '2×', '4×']);
    expect(speed.value).toBe('1');
    fireEvent.change(speed, { target: { value: '0.25' } });
    expect(clock.getStatus().speed).toBe(0.25);
    act(() => clock.faster());
    expect(speed.value).toBe('0.5');
  });

  it('shows the playback position as text, updated without re-rendering', () => {
    const { clock } = setup();
    const position = screen.getByRole('status', { name: 'Playback position' });
    expect(position.textContent).toBe('0.0 s / 90.4 s');
    clock.seek(12.44);
    expect(position.textContent).toBe('12.4 s / 90.4 s');
  });

  it('disables play until a lap has loaded', () => {
    setup(0);
    expect((screen.getByRole('button', { name: 'Play' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('lists the keyboard shortcuts', () => {
    setup();
    expect(screen.getByText(/Space play\/pause/)).toBeTruthy();
  });
});
