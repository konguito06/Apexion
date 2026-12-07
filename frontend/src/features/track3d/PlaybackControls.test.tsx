import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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

  it('has a time slider from 0 to the longest lap, with its value as text, updated without re-rendering', () => {
    const { clock } = setup();
    const slider = screen.getByRole('slider', { name: 'Playback time' }) as HTMLInputElement;
    expect(slider.min).toBe('0');
    expect(slider.max).toBe('90.4');
    expect(slider.getAttribute('aria-valuetext')).toBe('0.0 s');
    clock.seek(12.44);
    expect(slider.getAttribute('aria-valuetext')).toBe('12.4 s');
    expect(Number(slider.value)).toBeCloseTo(12.4, 1);
    expect(screen.getByText('12.4 s / 90.4 s')).toBeTruthy();
  });

  it('moves the cars when the slider is dragged', () => {
    const { playback } = setup();
    fireEvent.change(screen.getByRole('slider', { name: 'Playback time' }), { target: { value: '30.5' } });
    expect(playback.state).toEqual({ mode: 'time', value: 30.5 });
  });

  it('switches to a distance slider over the track length, pressed state on the active mode', () => {
    const { playback } = setup();
    const modes = screen.getByRole('group', { name: 'Slider mode' });
    const time = within(modes).getByRole('button', { name: 'Time' });
    const distance = within(modes).getByRole('button', { name: 'Distance' });
    expect(time.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(distance);
    expect(distance.getAttribute('aria-pressed')).toBe('true');
    expect(time.getAttribute('aria-pressed')).toBe('false');
    expect(playback.state.mode).toBe('distance');
    const slider = screen.getByRole('slider', { name: 'Playback distance' }) as HTMLInputElement;
    expect(slider.max).toBe('628.3');
    fireEvent.change(slider, { target: { value: '500' } });
    expect(slider.getAttribute('aria-valuetext')).toBe('500 m');
  });

  it('disables play and the slider until a lap has loaded', () => {
    setup(0);
    expect((screen.getByRole('button', { name: 'Play' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('slider', { name: 'Playback time' }) as HTMLInputElement).disabled).toBe(true);
  });

  it('lists the keyboard shortcuts', () => {
    setup();
    expect(screen.getByText(/Space play\/pause/)).toBeTruthy();
  });
});
