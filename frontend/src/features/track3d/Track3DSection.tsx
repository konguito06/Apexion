import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleHelp, RefreshCw, Rotate3d } from 'lucide-react';
import { ApiError } from '../../api';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { loadLapCatalogue, loadLapTrace, loadTrack } from './api';
import { CAR_MODEL_CREDIT, DECORATIVE_NOTE } from './honesty';
import { LapPicker } from './LapPicker';
import { tracksideAvailable, type CameraChoice, type CameraMode } from './camera';
import { CameraControls } from './CameraControls';
import { PlaybackControls } from './PlaybackControls';
import { createPlaybackTime, EMPTY_TIMELINE, timelineFor } from './playback';
import { handlePlaybackKey, SHORTCUT_HINT } from './shortcuts';
import { prefersReducedMotion, usePlaybackClock } from './usePlaybackClock';
import { carColors, carLabel, defaultSelection, lapKey, MIN_LAPS } from './selection';
import { track3dSupport } from './support';
import { WEBGL_UNAVAILABLE, webglAvailable } from './webgl';
import type { LapCatalogue, LapRef, LapTrace, SceneCar, TrackGeometry } from './types';
import './track3d.css';

// The 3D stack is a separate chunk: it downloads only when a supported session is shown and WebGL works.
const Scene = lazy(() => import('./Scene'));

export type Track3DSectionProps = { year: number; event: string; session: string };

type Failure = { status: 'error'; message: string; retryable: boolean };
type Load<T> = { status: 'loading' } | { status: 'ready'; data: T } | Failure;

/** 503 (OpenF1 or the backend unavailable) and an unreachable backend are worth retrying; 404 and 422 are answers. */
function failure(error: unknown): Failure {
  const status = error instanceof ApiError ? error.status : null;
  return { status: 'error', message: error instanceof Error ? error.message : 'The request failed.', retryable: status === null || status === 503 };
}

/** 3D Track section: lazy-loaded by App, driven by the global season, event and session. */
export default function Track3DSection({ year, event, session }: Track3DSectionProps) {
  const support = track3dSupport(year, event, session);
  return <section className="panel track3d-panel" aria-labelledby="track3d-title">
    <div className="panel-head"><div><div className="eyebrow">OPENF1 POSITIONS · RECONSTRUCTED CIRCUIT</div><h2 id="track3d-title">Compare laps in 3D</h2></div><Rotate3d size={18} aria-hidden="true"/></div>
    {support.supported
      // Keyed by session so a new selection starts from a clean state.
      ? <CompareLaps key={`${year}|${event}|${session}`} year={year} event={event} session={session}/>
      : <div className="empty large track3d-unsupported" role="status">{support.message}</div>}
  </section>;
}

function CompareLaps({ year, event, session }: Track3DSectionProps) {
  const [track, setTrack] = useState<Load<TrackGeometry>>({ status: 'loading' });
  const [catalogue, setCatalogue] = useState<Load<LapCatalogue>>({ status: 'loading' });
  const [trackAttempt, setTrackAttempt] = useState(0);
  const [catalogueAttempt, setCatalogueAttempt] = useState(0);
  const [selection, setSelection] = useState<LapRef[]>([]);
  const [traces, setTraces] = useState<Record<string, Load<LapTrace>>>({});
  const [webgl] = useState(webglAvailable);
  // The moment the cars show, read by the scene every frame (see playback.ts).
  const [playback] = useState(createPlaybackTime);
  const [reducedMotion] = useState(prefersReducedMotion);
  const [cameraMode, setCameraMode] = useState<CameraMode>('orbit');
  const [cornerIndex, setCornerIndex] = useState(0);
  const [followKey, setFollowKey] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // Track and lap list load in parallel, each with its own retry, and show as soon as they arrive.
  useEffect(() => {
    let active = true;
    setTrack({ status: 'loading' });
    loadTrack(year, event, session).then(data => { if (active) setTrack({ status: 'ready', data }); }).catch(error => { if (active) setTrack(failure(error)); });
    return () => { active = false; };
  }, [year, event, session, trackAttempt]);
  useEffect(() => {
    let active = true;
    setCatalogue({ status: 'loading' });
    loadLapCatalogue(year, event, session).then(data => { if (active) { setCatalogue({ status: 'ready', data }); setSelection(defaultSelection(data)); } }).catch(error => { if (active) setCatalogue(failure(error)); });
    return () => { active = false; };
  }, [year, event, session, catalogueAttempt]);

  // Each selected lap loads on its own, so one failed lap doesn't hide the others.
  const requestTrace = useCallback((ref: LapRef) => {
    const key = lapKey(ref);
    setTraces(current => ({ ...current, [key]: { status: 'loading' } }));
    loadLapTrace(year, event, session, ref.driver, ref.lap)
      .then(data => { if (mounted.current) setTraces(current => ({ ...current, [key]: { status: 'ready', data } })); })
      .catch(error => { if (mounted.current) setTraces(current => ({ ...current, [key]: failure(error) })); });
  }, [year, event, session]);
  useEffect(() => {
    for (const ref of selection) if (!traces[lapKey(ref)]) requestTrace(ref);
  }, [selection, traces, requestTrace]);

  const laps = catalogue.status === 'ready' ? catalogue.data : null;
  const colors = useMemo(() => (laps ? carColors(laps, selection) : []), [laps, selection]);
  const cars = useMemo<SceneCar[]>(() => selection.map((ref, index) => {
    const trace = traces[lapKey(ref)];
    return { key: lapKey(ref), ref, label: carLabel(ref), color: colors[index], trace: trace?.status === 'ready' ? trace.data : null };
  }), [selection, traces, colors]);

  // The clock runs over the loaded laps; it plays, pauses and follows the keyboard without re-rendering per frame.
  const timeline = useMemo(() => (track.status === 'ready' ? timelineFor(cars, track.data.length_m) : EMPTY_TIMELINE), [cars, track]);
  const clock = usePlaybackClock(playback, timeline, reducedMotion);
  const sceneShown = webgl && track.status === 'ready';

  // The chosen car defaults to the first selected lap and falls back to it when its lap is removed. Trackside needs corners.
  const chosenKey = cars.some(car => car.key === followKey) ? followKey : (cars[0]?.key ?? null);
  const corners = track.status === 'ready' ? track.data.corners : [];
  const mode: CameraMode = cameraMode === 'trackside' && !tracksideAvailable(corners) ? 'orbit' : cameraMode;
  const corner = mode === 'trackside' ? corners[Math.min(cornerIndex, corners.length - 1)] ?? null : null;
  const camera = useMemo<CameraChoice>(() => ({ mode, corner, carKey: chosenKey }), [mode, corner, chosenKey]);

  const lapStatus = (ref: LapRef) => {
    const trace = traces[lapKey(ref)];
    if (!trace || trace.status === 'loading') return <p className="track3d-lap-status" role="status"><span className="loading-spinner" aria-hidden="true"/>Loading {ref.driver} lap {ref.lap}…</p>;
    if (trace.status === 'error') return <div className="track3d-lap-status error" role="alert"><span>{trace.message}</span>{trace.retryable && <button type="button" onClick={() => requestTrace(ref)} aria-label={`Retry ${ref.driver} lap ${ref.lap}`}><RefreshCw size={12} aria-hidden="true"/> Retry</button>}</div>;
    return null;
  };

  return <>
    {catalogue.status === 'loading' && <Status>Loading the lap list from OpenF1… the first visit to a session takes a few seconds; after that it opens from the cache.</Status>}
    {catalogue.status === 'error' && <ErrorAlert failure={catalogue} label="Retry loading the lap list" onRetry={() => setCatalogueAttempt(count => count + 1)}/>}
    {laps && (selection.length >= MIN_LAPS
      ? <LapPicker catalogue={laps} selection={selection} colors={colors} onChange={setSelection} renderStatus={lapStatus}/>
      : <div className="empty" role="status">This session has fewer than {MIN_LAPS} complete laps to compare.</div>)}
    {/* Shortcuts act only while focus is in the player (the view or its control bar), never elsewhere on the page. */}
    <div className="track3d-player" onKeyDown={event => handlePlaybackKey(event, clock)}>
      <div className="track3d-stage" tabIndex={sceneShown ? 0 : undefined} role={sceneShown ? 'group' : undefined}
        aria-label={sceneShown ? `3D view. Keyboard: ${SHORTCUT_HINT}` : undefined}>
        {!webgl ? <StageMessage alert>{WEBGL_UNAVAILABLE}</StageMessage>
          : track.status === 'loading' ? <StageMessage><span className="loading-spinner" aria-hidden="true"/>Loading the track geometry… building it from OpenF1 positions takes a few seconds the first time.</StageMessage>
            : track.status === 'error' ? <StageMessage alert><span>{track.message}</span>{track.retryable && <button type="button" className="secondary" onClick={() => setTrackAttempt(count => count + 1)}><RefreshCw size={13} aria-hidden="true"/> Retry loading the track</button>}</StageMessage>
              : <ErrorBoundary fallback={() => <StageMessage alert>{WEBGL_UNAVAILABLE}</StageMessage>}>
                <Suspense fallback={<StageMessage><span className="loading-spinner" aria-hidden="true"/>Loading the 3D view…</StageMessage>}><Scene track={track.data} cars={cars} playback={playback} camera={camera} reducedMotion={reducedMotion}/></Suspense>
              </ErrorBoundary>}
      </div>
      {sceneShown && <div className="track3d-bar">
        <PlaybackControls clock={clock}/>
        <CameraControls mode={mode} onModeChange={setCameraMode} corners={corners} cornerIndex={Math.min(cornerIndex, Math.max(corners.length - 1, 0))} onCornerChange={setCornerIndex}
          cars={cars} carKey={chosenKey} onCarChange={setFollowKey}/>
      </div>}
    </div>
    {track.status === 'ready' && <div className="data-provenance"><b>{track.data.provider}</b><span>{track.data.data_source}</span>{laps && <span>{laps.data_source}</span>}<span>{DECORATIVE_NOTE}</span><CarModelCredit/></div>}
  </>;
}

/**
 * The car model's credit, next to the view that shows it, as its licence (CC BY 4.0) asks: the licence file's words,
 * with the addresses as links, what the car is, and the changes made.
 */
function CarModelCredit() {
  const { title, titleUrl, author, authorUrl, licence, licenceUrl, note, changes } = CAR_MODEL_CREDIT;
  const link = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer">{text}</a>;
  return <span className="track3d-credit">Car model: {note} This work is based on "{link(titleUrl, title)}" by {link(authorUrl, author)} licensed under {link(licenceUrl, licence)}. {changes}</span>;
}

function Status({ children }: { children: ReactNode }) {
  return <div className="data-loading" role="status"><span className="loading-spinner" aria-hidden="true"/>{children}</div>;
}

function ErrorAlert({ failure, label, onRetry }: { failure: Failure; label: string; onRetry: () => void }) {
  return <div className="alert" role="alert"><CircleHelp size={16} aria-hidden="true"/><span>{failure.message}</span>{failure.retryable && <button type="button" onClick={onRetry} aria-label={label}>Retry</button>}</div>;
}

function StageMessage({ children, alert = false }: { children: ReactNode; alert?: boolean }) {
  return <div className={`track3d-stage-message ${alert ? 'error' : ''}`} role={alert ? 'alert' : 'status'}>{children}</div>;
}
