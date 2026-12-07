import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Rotate3d } from 'lucide-react';
import { loadLapCatalogue, loadTrack } from './api';
import { LapPicker } from './LapPicker';
import { carColors, defaultSelection, MIN_LAPS } from './selection';
import { track3dSupport } from './support';
import type { LapCatalogue, LapRef, TrackGeometry } from './types';
import './track3d.css';

// The 3D stack is a separate chunk: it downloads only when a supported session is shown here.
const Scene = lazy(() => import('./Scene'));

export type Track3DSectionProps = { year: number; event: string; session: string };

type Load<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string };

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
  const [selection, setSelection] = useState<LapRef[]>([]);

  // Track and lap list load in parallel; each shows on its own as soon as it arrives.
  useEffect(() => {
    let active = true;
    const fail = (error: unknown) => ({ status: 'error' as const, message: error instanceof Error ? error.message : 'The request failed.' });
    loadTrack(year, event, session).then(data => { if (active) setTrack({ status: 'ready', data }); }).catch(error => { if (active) setTrack(fail(error)); });
    loadLapCatalogue(year, event, session).then(data => { if (active) { setCatalogue({ status: 'ready', data }); setSelection(defaultSelection(data)); } }).catch(error => { if (active) setCatalogue(fail(error)); });
    return () => { active = false; };
  }, [year, event, session]);

  const laps = catalogue.status === 'ready' ? catalogue.data : null;
  const colors = useMemo(() => (laps ? carColors(laps, selection) : []), [laps, selection]);

  return <>
    {catalogue.status === 'loading' && <Status>Loading the lap list from OpenF1…</Status>}
    {catalogue.status === 'error' && <div className="alert" role="alert"><span>{catalogue.message}</span></div>}
    {laps && (selection.length >= MIN_LAPS
      ? <LapPicker catalogue={laps} selection={selection} colors={colors} onChange={setSelection}/>
      : <div className="empty" role="status">This session has fewer than {MIN_LAPS} complete laps to compare.</div>)}
    <div className="track3d-stage">
      {track.status === 'loading' && <StageMessage>Loading the track geometry…</StageMessage>}
      {track.status === 'error' && <StageMessage alert>{track.message}</StageMessage>}
      {track.status === 'ready' && <Suspense fallback={<StageMessage>Loading the 3D view…</StageMessage>}><Scene/></Suspense>}
    </div>
  </>;
}

function Status({ children }: { children: ReactNode }) {
  return <div className="data-loading" role="status"><span className="loading-spinner"/>{children}</div>;
}

function StageMessage({ children, alert = false }: { children: ReactNode; alert?: boolean }) {
  return <div className={`track3d-stage-message ${alert ? 'error' : ''}`} role={alert ? 'alert' : 'status'}>{children}</div>;
}
