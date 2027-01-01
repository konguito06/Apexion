import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { SceneProps } from './Scene';

// jsdom has no WebGL: the scene is replaced by a marker listing each car and whether its trace arrived.
const stub = vi.hoisted(() => ({ webgl: true, sceneThrows: false }));
vi.mock('./Scene', () => ({
  default: ({ track, cars, camera, reducedMotion }: SceneProps) => {
    if (stub.sceneThrows) throw new Error('Error creating WebGL context.');
    return <div data-testid="scene" data-track={track.circuit_name} data-camera={`${camera.mode}|${camera.corner?.number ?? '-'}|${camera.carKey}`} data-reduced-motion={String(reducedMotion)}>{cars.map(car => <span key={car.key}>{`${car.label}:${car.trace ? 'ready' : 'none'}`}</span>)}</div>;
  },
}));
vi.mock('./webgl', async importOriginal => ({ ...await importOriginal<typeof import('./webgl')>(), webglAvailable: () => stub.webgl }));

import Track3DSection from './Track3DSection';
import { track3dSupport } from './support';
import { clearTrack3DCache } from './api';
import { catalogueFixture, trackFixture, traceFixture } from './fixtures';
import { CAR_MODEL_CREDIT, DECORATIVE_NOTE } from './honesty';

beforeEach(() => { stub.webgl = true; stub.sceneThrows = false; });
afterEach(() => { cleanup(); clearTrack3DCache(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const openf1Down = () => json({ detail: 'OpenF1 is unavailable right now (503). Try again in a minute.' }, 503);

type Route = (url: string) => Response | Promise<Response> | undefined;

/** Serves the fixture session; `override` can answer any URL first. */
function stubSession(override: Route = () => undefined) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const custom = await override(url);
    if (custom) return custom;
    if (url.includes('/track?')) return json(trackFixture);
    if (url.includes('/lap-traces?')) return json(catalogueFixture);
    const lap = url.match(/\/lap-traces\/(\w+)\/(\d+)\?/);
    if (lap) return json({ ...traceFixture, driver: lap[1], lap: Number(lap[2]) });
    return json({ detail: 'Not found' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderSession = () => render(<Track3DSection year={2026} event="Example Grand Prix" session="Qualifying"/>);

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
    const fetchMock = stubSession();
    render(<Track3DSection year={2021} event="Bahrain Grand Prix" session="Race"/>);
    expect(screen.getByRole('status').textContent).toContain('3D Track covers 2023 onwards');
    expect(screen.queryByTestId('scene')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says practice sessions are not supported yet and requests nothing', () => {
    const fetchMock = stubSession();
    render(<Track3DSection year={2024} event="Bahrain Grand Prix" session="Practice 1"/>);
    expect(screen.getByRole('status').textContent).toContain('Practice sessions are not supported yet');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for a session when none is selected and requests nothing', () => {
    const fetchMock = stubSession();
    render(<Track3DSection year={2024} event="" session="Race"/>);
    expect(screen.getByRole('status').textContent).toContain('Select a Grand Prix and a session');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requests the track and lap list, selects the two fastest valid laps from different drivers and loads their traces', async () => {
    const fetchMock = stubSession();
    renderSession();
    expect(await screen.findByRole('group', { name: 'Car 1: VER · L18' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Car 2: NOR · L17' })).toBeTruthy();
    const scene = await screen.findByTestId('scene');
    expect(scene.getAttribute('data-track')).toBe('Example Oval');
    expect(await within(scene).findByText('VER · L18:ready')).toBeTruthy();
    expect(await within(scene).findByText('NOR · L17:ready')).toBeTruthy();
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toContain('/api/sessions/2026/Example%20Grand%20Prix/track?session=Qualifying');
    expect(urls).toContain('/api/sessions/2026/Example%20Grand%20Prix/lap-traces?session=Qualifying');
    expect(urls).toContain('/api/sessions/2026/Example%20Grand%20Prix/lap-traces/VER/18?session=Qualifying');
    expect(screen.getByText(trackFixture.data_source)).toBeTruthy();
    // Kerbs, width, grass and sky are described as decoration next to the provenance.
    expect(screen.getByText(DECORATIVE_NOTE)).toBeTruthy();
    expect(DECORATIVE_NOTE).toContain('kerbs, placed from corner positions');
  });

  it('credits the car model next to the view, with links to the model, its author and its licence', async () => {
    stubSession();
    renderSession();
    await screen.findByTestId('scene');
    const credit = screen.getByRole('link', { name: CAR_MODEL_CREDIT.title }).closest('span')!;
    expect(credit.textContent).toBe(`Car model: ${CAR_MODEL_CREDIT.note} This work is based on "Formula 1 2022 Car" by luis.adrian.villagrana licensed under CC-BY-4.0. ${CAR_MODEL_CREDIT.changes}`);
    const links = within(credit).getAllByRole('link');
    expect(links.map(link => link.getAttribute('href'))).toEqual([CAR_MODEL_CREDIT.titleUrl, CAR_MODEL_CREDIT.authorUrl, CAR_MODEL_CREDIT.licenceUrl]);
    links.forEach(link => expect(link.getAttribute('rel')).toBe('noreferrer'));
    // It sits with the provenance notes, next to the decorative elements, which still include the steering.
    expect(credit.parentElement).toBe(screen.getByText(DECORATIVE_NOTE).parentElement);
    expect(DECORATIVE_NOTE).toContain('front-wheel steering');
  });
});

/** jsdom has no matchMedia; this one answers the reduced-motion query, so tests choose whether playback starts by itself. */
const stubReducedMotion = (reduce: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('prefers-reduced-motion'), media: query }));

describe('Track3DSection playback', () => {
  it('starts paused when the user prefers reduced motion, then plays and pauses from the control bar', async () => {
    stubReducedMotion(true);
    stubSession();
    renderSession();
    const controls = await screen.findByRole('group', { name: 'Playback' });
    await within(await screen.findByTestId('scene')).findByText('NOR · L17:ready');
    const play = within(controls).getByRole('button', { name: 'Play' });
    expect(within(controls).getByRole('slider', { name: 'Playback time' }).getAttribute('aria-valuetext')).toBe('0.0 s');
    expect(within(controls).getByText(`0.0 s / ${traceFixture.lap_time_s!.toFixed(1)} s`)).toBeTruthy();
    fireEvent.click(play);
    expect(within(controls).getByRole('button', { name: 'Pause' })).toBeTruthy();
    fireEvent.click(within(controls).getByRole('button', { name: 'Pause' }));
    expect(within(controls).getByRole('button', { name: 'Play' })).toBeTruthy();
  });

  it('starts by itself otherwise', async () => {
    stubReducedMotion(false);
    stubSession();
    renderSession();
    const controls = await screen.findByRole('group', { name: 'Playback' });
    expect(await within(controls).findByRole('button', { name: 'Pause' })).toBeTruthy();
  });

  it('answers the keyboard shortcuts in the 3D view and its controls, but not in the lap picker', async () => {
    stubReducedMotion(true);
    stubSession();
    renderSession();
    await within(await screen.findByTestId('scene')).findByText('NOR · L17:ready');
    const view = screen.getByRole('group', { name: /^3D view\. Keyboard:/ });
    const slider = screen.getByRole('slider', { name: 'Playback time' });
    const position = () => slider.getAttribute('aria-valuetext');
    fireEvent.keyDown(view, { key: 'ArrowRight' });
    fireEvent.keyDown(view, { key: 'ArrowRight' });
    expect(position()).toBe('2.0 s');
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(position()).toBe('1.0 s');
    fireEvent.keyDown(view, { key: 'End' });
    expect(position()).toBe('88.1 s');
    fireEvent.keyDown(view, { key: 'Home' });
    expect(position()).toBe('0.0 s');
    fireEvent.keyDown(view, { key: ']' });
    expect((screen.getByRole('combobox', { name: 'Playback speed' }) as HTMLSelectElement).value).toBe('2');
    fireEvent.keyDown(view, { key: ' ' });
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    fireEvent.keyDown(view, { key: ' ' });
    // Keys pressed in the lap picker keep their own meaning.
    const picker = within(screen.getByRole('group', { name: 'Car 1: VER · L18' })).getAllByRole('combobox')[0];
    fireEvent.keyDown(picker, { key: 'ArrowRight' });
    fireEvent.keyDown(picker, { key: ' ' });
    expect(position()).toBe('0.0 s');
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  });

  it('switches the slider to distance, keeping the first car in place, and steps 50 m there', async () => {
    stubReducedMotion(true);
    stubSession();
    renderSession();
    await within(await screen.findByTestId('scene')).findByText('NOR · L17:ready');
    const view = screen.getByRole('group', { name: /^3D view\. Keyboard:/ });
    fireEvent.keyDown(view, { key: 'End' });
    fireEvent.click(screen.getByRole('button', { name: 'Distance' }));
    // The first car had finished: in distance mode it stays at the line, the end of the track.
    const slider = screen.getByRole('slider', { name: 'Playback distance' });
    expect(slider.getAttribute('aria-valuetext')).toBe(`${Math.round(trackFixture.length_m)} m`);
    fireEvent.keyDown(view, { key: 'Home' });
    fireEvent.keyDown(view, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuetext')).toBe('50 m');
  });
});

describe('Track3DSection cameras', () => {
  it('starts on orbit following the first selected lap, and passes the camera, corner and car to the scene', async () => {
    stubReducedMotion(true);
    stubSession();
    renderSession();
    const scene = await screen.findByTestId('scene');
    await within(scene).findByText('NOR · L17:ready');
    expect(scene.getAttribute('data-camera')).toBe('orbit|-|VER|18');
    expect(scene.getAttribute('data-reduced-motion')).toBe('true');
    const cameras = screen.getByRole('group', { name: 'Camera' });
    fireEvent.change(within(cameras).getByRole('combobox', { name: 'Camera' }), { target: { value: 'trackside' } });
    expect(scene.getAttribute('data-camera')).toBe('trackside|1|VER|18');
    fireEvent.change(within(cameras).getByRole('combobox', { name: 'Trackside corner' }), { target: { value: '1' } });
    expect(scene.getAttribute('data-camera')).toBe('trackside|2|VER|18');
    fireEvent.change(within(cameras).getByRole('combobox', { name: 'Car to follow' }), { target: { value: 'NOR|17' } });
    fireEvent.change(within(cameras).getByRole('combobox', { name: 'Camera' }), { target: { value: 'chase' } });
    expect(scene.getAttribute('data-camera')).toBe('chase|-|NOR|17');
  });

  it('falls back to orbit and hides trackside without corners', async () => {
    stubReducedMotion(true);
    stubSession(url => (url.includes('/track?') ? json({ ...trackFixture, corners: [], corners_source: 'none' }) : undefined));
    renderSession();
    const scene = await screen.findByTestId('scene');
    const camera = screen.getByRole('combobox', { name: 'Camera' }) as HTMLSelectElement;
    expect([...camera.options].find(option => option.value === 'trackside')?.disabled).toBe(true);
    expect(scene.getAttribute('data-camera')).toMatch(/^orbit\|-\|/);
  });
});

describe('Track3DSection loading and error states', () => {
  it('says what it is loading', async () => {
    stubSession(() => new Promise<Response>(() => {}));
    renderSession();
    const messages = screen.getAllByRole('status').map(node => node.textContent);
    expect(messages.some(text => text?.includes('Loading the lap list from OpenF1'))).toBe(true);
    expect(messages.some(text => text?.includes('Loading the track geometry'))).toBe(true);
  });

  it('shows a 503 detail naming OpenF1 with a retry button for the lap list', async () => {
    let failCatalogue = true;
    const fetchMock = stubSession(url => (url.includes('/lap-traces?') && failCatalogue ? openf1Down() : undefined));
    renderSession();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('OpenF1 is unavailable right now (503)');
    failCatalogue = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry loading the lap list' }));
    expect(await screen.findByRole('group', { name: 'Car 1: VER · L18' })).toBeTruthy();
    // The track had loaded; retrying the lap list doesn't ask for it again.
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/track?'))).toHaveLength(1);
  });

  it('shows a 404 or 422 detail without a retry button', async () => {
    stubSession(url => (url.includes('/track?') ? json({ detail: 'This session has no position data to build the track from.' }, 404) : undefined));
    renderSession();
    const alert = await screen.findByText('This session has no position data to build the track from.');
    expect(within(alert.closest('[role="alert"]') as HTMLElement).queryByRole('button')).toBeNull();
    expect(await screen.findByRole('group', { name: 'Car 1: VER · L18' })).toBeTruthy();
  });

  it('retries the track after a 503', async () => {
    let failTrack = true;
    stubSession(url => (url.includes('/track?') && failTrack ? openf1Down() : undefined));
    renderSession();
    const retry = await screen.findByRole('button', { name: /Retry loading the track/ });
    failTrack = false;
    fireEvent.click(retry);
    expect(await screen.findByTestId('scene')).toBeTruthy();
  });

  it('shows a failed lap with its own error while the other laps still load', async () => {
    let failNorris = true;
    stubSession(url => (url.includes('/lap-traces/NOR/17?') && failNorris ? openf1Down() : undefined));
    renderSession();
    const norris = await screen.findByRole('group', { name: 'Car 2: NOR · L17' });
    expect((await within(norris).findByRole('alert')).textContent).toContain('OpenF1 is unavailable right now (503)');
    const scene = await screen.findByTestId('scene');
    expect(await within(scene).findByText('VER · L18:ready')).toBeTruthy();
    expect(within(scene).getByText('NOR · L17:none')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Car 1: VER · L18' })).queryByRole('alert')).toBeNull();
    failNorris = false;
    fireEvent.click(within(norris).getByRole('button', { name: 'Retry NOR lap 17' }));
    expect(await within(scene).findByText('NOR · L17:ready')).toBeTruthy();
    expect(within(norris).queryByRole('alert')).toBeNull();
  });

  it('says when WebGL is unavailable and keeps the lap list usable', async () => {
    stub.webgl = false;
    stubSession();
    renderSession();
    expect((await screen.findByRole('alert')).textContent).toContain('could not start WebGL');
    expect(await screen.findByRole('group', { name: 'Car 1: VER · L18' })).toBeTruthy();
    expect(screen.queryByTestId('scene')).toBeNull();
  });

  it('falls back to the WebGL message when the 3D view fails to start', async () => {
    stub.sceneThrows = true;
    // The thrown error is expected; keep React and jsdom from printing it.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const silence = (event: ErrorEvent) => event.preventDefault();
    window.addEventListener('error', silence);
    stubSession();
    renderSession();
    expect((await screen.findByText(/could not start WebGL/)).closest('[role="alert"]')).toBeTruthy();
    window.removeEventListener('error', silence);
  });
});
