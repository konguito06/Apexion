import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPhoneScreen, PHONE_SCREEN_QUERY } from './device';

afterEach(() => { vi.unstubAllGlobals(); });

describe('isPhoneScreen', () => {
  it('follows the app\'s phone breakpoint', () => {
    const queries: string[] = [];
    vi.stubGlobal('matchMedia', (query: string) => { queries.push(query); return { matches: true, media: query }; });
    expect(isPhoneScreen()).toBe(true);
    expect(queries).toEqual([PHONE_SCREEN_QUERY]);
    expect(PHONE_SCREEN_QUERY).toBe('(max-width: 680px)');
  });

  it('is false on a larger screen, and where the browser has no matchMedia', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }));
    expect(isPhoneScreen()).toBe(false);
    vi.stubGlobal('matchMedia', undefined);
    expect(isPhoneScreen()).toBe(false);
  });
});
