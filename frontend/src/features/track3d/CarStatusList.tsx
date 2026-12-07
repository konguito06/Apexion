import type { CSSProperties } from 'react';
import { formatTime } from '../../time';
import { HIDDEN_TEXT, type CarVisibility } from './placement';

/** What the scene reports about each drawn car (see Cars), kept free of three.js so it can render and be tested anywhere. */
export type CarStatus = {
  key: string; label: string; color: string; visibility: CarVisibility;
  /** In time mode, the lap time of a car that has finished and waits at the line; otherwise null. */
  finishedLapS: number | null;
};

/**
 * Over the 3D view: each hidden car with its label and the reason ("no data", "in pit lane"), and each car waiting at
 * the line with its lap time (spec: "Finished car"). A hidden car has no place on the track to carry a label, so it
 * is named here; a finished car's label also shows its time. Always rendered, so screen readers hear changes.
 */
export function CarStatusList({ statuses }: { statuses: CarStatus[] }) {
  const listed = statuses.filter(status => status.visibility !== 'shown' || status.finishedLapS !== null);
  return <ul className="track3d-car-status" aria-live="polite" aria-label="Cars hidden or finished">
    {listed.map(status => <li key={status.key} style={{ '--car-color': status.color } as CSSProperties}>
      <span className="track3d-car-swatch" aria-hidden="true"/>{status.label}: {status.visibility !== 'shown' ? HIDDEN_TEXT[status.visibility] : `finished in ${formatTime(status.finishedLapS)}`}
    </li>)}
  </ul>;
}
