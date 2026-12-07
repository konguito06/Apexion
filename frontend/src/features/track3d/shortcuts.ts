// Playback keyboard shortcuts (track-3d-viewer spec, "Playback and slider"): space play/pause, left/right arrows one
// step, `[`/`]` slower/faster, Home/End. Pure, so which keys act where is tested without a browser.
import type { PlaybackClock } from './clock';

export type PlaybackShortcut = 'toggle' | 'back' | 'forward' | 'slower' | 'faster' | 'home' | 'end';

const KEYS: Record<string, PlaybackShortcut> = {
  ' ': 'toggle', ArrowLeft: 'back', ArrowRight: 'forward', '[': 'slower', ']': 'faster', Home: 'home', End: 'end',
};

/** Shown next to the controls and read out with the 3D view, so the shortcuts can be found. */
export const SHORTCUT_HINT = 'Space play/pause · ← → step · [ ] speed · Home/End';

type KeyLike = { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; target: EventTarget | null };

/**
 * The shortcut a key press asks for, or null when it should keep its usual meaning. The listener sits on the player
 * (the 3D view and its control bar), so keys pressed elsewhere on the page never reach it. Inside it:
 * - selects and text fields keep every key (arrows change a select, space opens it);
 * - buttons, links and checkboxes keep space, which activates them;
 * - the playback slider gives its keys to the shortcuts, so arrows step by 1 s or 50 m there too;
 * - key combinations with Ctrl, Alt or Cmd are left to the browser.
 */
export function playbackShortcut(event: KeyLike): PlaybackShortcut | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  const shortcut = KEYS[event.key];
  if (!shortcut) return null;
  const target = event.target;
  if (target instanceof HTMLElement) {
    if (target.isContentEditable || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return null;
    if (target instanceof HTMLInputElement) {
      if (target.type === 'range') return shortcut;
      if (target.type !== 'checkbox' && target.type !== 'radio') return null;
      return shortcut === 'toggle' ? null : shortcut;
    }
    if (shortcut === 'toggle' && (target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement || target.tagName === 'SUMMARY')) return null;
  }
  return shortcut;
}

/** Runs a shortcut on the clock. */
export function runShortcut(clock: PlaybackClock, shortcut: PlaybackShortcut): void {
  switch (shortcut) {
    case 'toggle': clock.toggle(); break;
    case 'back': clock.step(-1); break;
    case 'forward': clock.step(1); break;
    case 'slower': clock.slower(); break;
    case 'faster': clock.faster(); break;
    case 'home': clock.home(); break;
    case 'end': clock.end(); break;
  }
}

/** A keydown handler for the player: runs the shortcut and stops the key's default action (scrolling, slider steps). */
export function handlePlaybackKey(event: KeyLike & { preventDefault(): void }, clock: PlaybackClock): void {
  const shortcut = playbackShortcut(event);
  if (!shortcut) return;
  event.preventDefault();
  runShortcut(clock, shortcut);
}
