import { describe, expect, it, vi } from 'vitest';
import { createPlaybackClock, type FrameScheduler } from './clock';
import { createPlaybackTime } from './playback';
import { handlePlaybackKey, playbackShortcut } from './shortcuts';

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, setup: (node: HTMLElementTagNameMap[K]) => void = () => {}) => {
  const node = document.createElement(tag);
  setup(node);
  return node;
};
const press = (key: string, target: EventTarget | null = element('div'), modifiers: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {}) => playbackShortcut({ key, target, ...modifiers });

describe('playbackShortcut', () => {
  it('maps space, arrows, brackets, Home and End on the 3D view', () => {
    expect(['', 'ArrowLeft', 'ArrowRight', '[', ']', 'Home', 'End'].map(key => press(key === '' ? ' ' : key)))
      .toEqual(['toggle', 'back', 'forward', 'slower', 'faster', 'home', 'end']);
    expect(press('a')).toBeNull();
    expect(press('ArrowUp')).toBeNull();
  });

  it('leaves every key to selects and text fields, so choosing a lap or typing is never hijacked', () => {
    const select = element('select');
    const text = element('input', node => { node.type = 'text'; });
    const area = element('textarea');
    for (const target of [select, text, area]) {
      expect(press(' ', target)).toBeNull();
      expect(press('ArrowRight', target)).toBeNull();
      expect(press('Home', target)).toBeNull();
    }
  });

  it('leaves space to buttons (it presses them) but still steps with the arrows there', () => {
    const button = element('button');
    expect(press(' ', button)).toBeNull();
    expect(press('ArrowLeft', button)).toBe('back');
    expect(press(']', button)).toBe('faster');
  });

  it('takes the slider keys, so arrows step by 1 s or 50 m on the slider too', () => {
    const slider = element('input', node => { node.type = 'range'; });
    expect(press('ArrowRight', slider)).toBe('forward');
    expect(press('End', slider)).toBe('end');
    expect(press(' ', slider)).toBe('toggle');
  });

  it('leaves key combinations to the browser', () => {
    expect(press('ArrowLeft', element('div'), { metaKey: true })).toBeNull();
    expect(press(']', element('div'), { ctrlKey: true })).toBeNull();
  });
});

describe('handlePlaybackKey', () => {
  const idle: FrameScheduler = { request: () => 1, cancel: () => {} };

  it('runs the shortcut on the clock and stops the default action', () => {
    const playback = createPlaybackTime();
    const clock = createPlaybackClock(playback, idle);
    clock.setTimeline({ durationS: 90, lengthM: 5000, reference: null });
    const preventDefault = vi.fn();
    handlePlaybackKey({ key: 'ArrowRight', target: element('div'), preventDefault }, clock);
    expect(playback.state.value).toBe(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    handlePlaybackKey({ key: ' ', target: element('div'), preventDefault }, clock);
    expect(clock.getStatus().playing).toBe(true);
    handlePlaybackKey({ key: 'x', target: element('div'), preventDefault }, clock);
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });
});
