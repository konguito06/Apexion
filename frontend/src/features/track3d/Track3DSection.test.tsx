import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// jsdom has no WebGL: the scene is replaced by a marker so the section's own states can be tested.
vi.mock('./Scene', () => ({ default: () => <div data-testid="scene"/> }));
import Track3DSection from './Track3DSection';
import { track3dSupport } from './support';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function stubFetch() {
  const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('track3dSupport', () => {
  it('accepts qualifying, sprint shootout and races from 2023', () => {
    expect(track3dSupport(2023, 'Qatar Grand Prix', 'Sprint Shootout')).toEqual({ supported: true });
    expect(track3dSupport(2026, 'Las Vegas Grand Prix', 'Qualifying')).toEqual({ supported: true });
    expect(track3dSupport(2024, 'Monaco Grand Prix', 'Race')).toEqual({ supported: true });
  });

  it('explains each unsupported selection', () => {
    expect(track3dSupport(2021, 'Bahrain Grand Prix', 'Race')).toMatchObject({ supported: false, reason: 'season' });
    expect(track3dSupport(2024, 'Bahrain Grand Prix', 'Practice 2')).toMatchObject({ supported: false, reason: 'practice' });
    expect(track3dSupport(2024, '', 'Race')).toMatchObject({ supported: false, reason: 'no-session' });
  });
});

describe('Track3DSection selection states', () => {
  it('says 3D Track covers 2023 onwards for an older season and requests nothing', () => {
    const fetchMock = stubFetch();
    render(<Track3DSection year={2021} event="Bahrain Grand Prix" session="Race"/>);
    expect(screen.getByRole('status').textContent).toContain('3D Track covers 2023 onwards');
    expect(screen.queryByTestId('scene')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says practice sessions are not supported yet and requests nothing', () => {
    const fetchMock = stubFetch();
    render(<Track3DSection year={2024} event="Bahrain Grand Prix" session="Practice 1"/>);
    expect(screen.getByRole('status').textContent).toContain('Practice sessions are not supported yet');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for a session when none is selected and requests nothing', () => {
    const fetchMock = stubFetch();
    render(<Track3DSection year={2024} event="" session="Race"/>);
    expect(screen.getByRole('status').textContent).toContain('Select a Grand Prix and a session');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts the 3D view for a supported session', async () => {
    stubFetch();
    render(<Track3DSection year={2024} event="Monaco Grand Prix" session="Qualifying"/>);
    expect(await screen.findByTestId('scene')).toBeTruthy();
  });
});
