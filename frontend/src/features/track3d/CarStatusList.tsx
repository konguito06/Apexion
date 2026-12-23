import type { CSSProperties } from 'react';
import { HIDDEN_TEXT, type CarVisibility } from './placement';

/** What the scene reports about each drawn car (see Cars), kept free of three.js so it can render and be tested anywhere. */
export type CarStatus = { key: string; label: string; color: string; visibility: CarVisibility };

/**
 * Over the 3D view: each hidden car with its label and the reason ("no data", "in pit lane"). A hidden car has no
 * place on the track to carry a label, so it is named here instead. Always rendered, so screen readers hear changes.
 */
export function CarStatusList({ statuses }: { statuses: CarStatus[] }) {
  const hidden = statuses.filter(status => status.visibility !== 'shown');
  return <ul className="track3d-car-status" aria-live="polite" aria-label="Cars not shown on the track">
    {hidden.map(status => status.visibility !== 'shown' && <li key={status.key} style={{ '--car-color': status.color } as CSSProperties}>
      <span className="track3d-car-swatch" aria-hidden="true"/>{status.label}: {HIDDEN_TEXT[status.visibility]}
    </li>)}
  </ul>;
}
