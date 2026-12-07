// Synthetic responses written from the track-geometry and lap-traces specs, for tests only (not real session data).
import track from './track.json';
import catalogue from './catalogue.json';
import trace from './trace.json';
// JSON imports widen tuples and string unions, hence the casts through unknown.
import type { LapCatalogue, LapTrace, TrackGeometry } from '../types';

export const trackFixture = track as unknown as TrackGeometry;
export const catalogueFixture = catalogue as unknown as LapCatalogue;
export const traceFixture = trace as unknown as LapTrace;
