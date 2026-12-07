import { request } from '../../api';
import type { LapCatalogue, LapTrace, TrackGeometry } from './types';

const base = (year: number, event: string) => `/api/sessions/${year}/${encodeURIComponent(event)}`;
const query = (session: string) => `?session=${encodeURIComponent(session)}`;

export const trackPath = (year: number, event: string, session: string) => `${base(year, event)}/track${query(session)}`;
export const lapCataloguePath = (year: number, event: string, session: string) => `${base(year, event)}/lap-traces${query(session)}`;
export const lapTracePath = (year: number, event: string, session: string, driver: string, lap: number) =>
  `${base(year, event)}/lap-traces/${encodeURIComponent(driver)}/${lap}${query(session)}`;

type SessionEntry = { track?: Promise<TrackGeometry>; catalogue?: Promise<LapCatalogue>; traces: Map<string, Promise<LapTrace>> };

// Kept in memory per session: going back to a session, or re-picking a lap, costs no request.
// Bounded so a long browsing session doesn't hold every trace it has seen.
const MAX_SESSIONS = 4;
const MAX_TRACES_PER_SESSION = 24;
const sessions = new Map<string, SessionEntry>();

/** Insert as the most recent entry and drop the oldest beyond `limit` (Map keeps insertion order). */
function put<K, V>(map: Map<K, V>, key: K, value: V, limit: number): V {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value as K);
  return value;
}

/** Share one request between concurrent callers, and forget it when it fails so a retry asks again. */
function remember<T>(get: () => Promise<T> | undefined, set: (value: Promise<T> | undefined) => void, load: () => Promise<T>): Promise<T> {
  const cached = get();
  if (cached) return cached;
  const pending = load();
  set(pending);
  pending.catch(() => { if (get() === pending) set(undefined); });
  return pending;
}

function entry(year: number, event: string, session: string): SessionEntry {
  const key = `${year}|${event}|${session}`;
  return put(sessions, key, sessions.get(key) ?? { traces: new Map() }, MAX_SESSIONS);
}

export function loadTrack(year: number, event: string, session: string): Promise<TrackGeometry> {
  const cached = entry(year, event, session);
  return remember(() => cached.track, value => { cached.track = value; }, () => request<TrackGeometry>(trackPath(year, event, session)));
}

export function loadLapCatalogue(year: number, event: string, session: string): Promise<LapCatalogue> {
  const cached = entry(year, event, session);
  return remember(() => cached.catalogue, value => { cached.catalogue = value; }, () => request<LapCatalogue>(lapCataloguePath(year, event, session)));
}

export function loadLapTrace(year: number, event: string, session: string, driver: string, lap: number): Promise<LapTrace> {
  const { traces } = entry(year, event, session);
  const key = `${driver}|${lap}`;
  return remember(
    () => traces.get(key),
    value => { if (value) put(traces, key, value, MAX_TRACES_PER_SESSION); else traces.delete(key); },
    () => request<LapTrace>(lapTracePath(year, event, session, driver, lap)),
  );
}

/** Drops every cached response (tests, or after the backend's data changed). */
export function clearTrack3DCache() {
  sessions.clear();
}
