import { lazy, Suspense, type ReactNode } from 'react';
import { Rotate3d } from 'lucide-react';
import { track3dSupport } from './support';
import './track3d.css';

// The 3D stack is a separate chunk: it downloads only when a supported session is shown here.
const Scene = lazy(() => import('./Scene'));

export type Track3DSectionProps = { year: number; event: string; session: string };

/** 3D Track section: lazy-loaded by App, driven by the global season, event and session. */
export default function Track3DSection({ year, event, session }: Track3DSectionProps) {
  const support = track3dSupport(year, event, session);
  return <section className="panel track3d-panel" aria-labelledby="track3d-title">
    <div className="panel-head"><div><div className="eyebrow">OPENF1 POSITIONS · RECONSTRUCTED CIRCUIT</div><h2 id="track3d-title">Compare laps in 3D</h2></div><Rotate3d size={18} aria-hidden="true"/></div>
    {support.supported
      ? <div className="track3d-stage"><Suspense fallback={<StageMessage>Loading the 3D view…</StageMessage>}><Scene/></Suspense></div>
      : <div className="empty large track3d-unsupported" role="status">{support.message}</div>}
  </section>;
}

function StageMessage({ children }: { children: ReactNode }) {
  return <div className="track3d-stage-message" role="status">{children}</div>;
}
