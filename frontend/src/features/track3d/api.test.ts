import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearTrack3DCache, lapTracePath, loadLapCatalogue, loadLapTrace, loadTrack, trackPath } from './api';
import { catalogueFixture, trackFixture, traceFixture } from './fixtures';

afterEach(() => { clearTrack3DCache(); vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function stubRoutes(routes: Record<string, () => Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const match = Object.keys(routes).find(path => url.includes(path));
    return match ? routes[match]() : json({ detail: 'Not found' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('3D Track API paths', () => {
  it('encodes the event, driver and session name', () => {
    expect(trackPath(2023, 'São Paulo Grand Prix', 'Sprint Shootout')).toBe('/api/sessions/2023/S%C3%A3o%20Paulo%20Grand%20Prix/track?session=Sprint%20Shootout');
    expect(lapTracePath(2026, 'Las Vegas Grand Prix', 'Race', 'NOR', 12)).toBe('/api/sessions/2026/Las%20Vegas%20Grand%20Prix/lap-traces/NOR/12?session=Race');
  });
});

describe('3D Track requests', () => {
  it('returns the track geometry and lap catalogue as served', async () => {
    stubRoutes({ '/track?': () => json(trackFixture), '/lap-traces?': () => json(catalogueFixture) });
    const [track, catalogue] = await Promise.all([loadTrack(2026, 'Example Grand Prix', 'Qualifying'), loadLapCatalogue(2026, 'Example Grand Prix', 'Qualifying')]);
    expect(track.centreline[0]).toMatchObject({ distance_m: 0 });
    expect(track.corners.map(corner => corner.number)).toEqual([1, 2]);
    expect(track.corners_source).toBe('multiviewer');
    expect(catalogue.fastest).toEqual({ driver: 'VER', lap: 18 });
    expect(catalogue.laps.find(lap => lap.driver === 'HAD' && lap.lap === 20)?.labels).toContain('incomplete');
  });

  it('keeps responses in memory per session', async () => {
    const fetchMock = stubRoutes({ '/track?': () => json(trackFixture) });
    await loadTrack(2026, 'Example Grand Prix', 'Qualifying');
    await loadTrack(2026, 'Example Grand Prix', 'Qualifying');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await loadTrack(2026, 'Example Grand Prix', 'Race');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain('session=Race');
  });

  it('shares one request between concurrent callers', async () => {
    const fetchMock = stubRoutes({ '/lap-traces?': () => json(catalogueFixture) });
    const [first, second] = await Promise.all([loadLapCatalogue(2026, 'Example Grand Prix', 'Qualifying'), loadLapCatalogue(2026, 'Example Grand Prix', 'Qualifying')]);
    expect(first).toBe(second);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('caches lap traces per driver and lap', async () => {
    const fetchMock = stubRoutes({ '/lap-traces/VER/18?': () => json(traceFixture), '/lap-traces/NOR/17?': () => json({ ...traceFixture, driver: 'NOR', lap: 17 }) });
    const trace = await loadLapTrace(2026, 'Example Grand Prix', 'Qualifying', 'VER', 18);
    expect(trace.channels.find(channel => channel.name === 'drs')?.available).toBe(false);
    expect(trace.position[0].distance_m).toBeLessThan(0);
    await loadLapTrace(2026, 'Example Grand Prix', 'Qualifying', 'VER', 18);
    expect((await loadLapTrace(2026, 'Example Grand Prix', 'Qualifying', 'NOR', 17)).driver).toBe('NOR');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('surfaces the detail of a failure and asks again on retry', async () => {
    let calls = 0;
    const fetchMock = stubRoutes({ '/track?': () => (++calls === 1 ? json({ detail: 'OpenF1 is unavailable (503). Try again shortly.' }, 503) : json(trackFixture)) });
    await expect(loadTrack(2026, 'Example Grand Prix', 'Qualifying')).rejects.toThrow('OpenF1 is unavailable (503). Try again shortly.');
    expect((await loadTrack(2026, 'Example Grand Prix', 'Qualifying')).circuit_name).toBe('Example Oval');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
