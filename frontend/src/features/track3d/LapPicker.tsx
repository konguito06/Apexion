import type { CSSProperties, ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { formatTime } from '../../time';
import { carLabel, findLap, isSelectable, LAP_LABEL_TEXT, lapForDriver, lapOptionText, MAX_LAPS, MIN_LAPS, nextLap, sameLap } from './selection';
import type { LapCatalogue, LapRef } from './types';

export type LapPickerProps = {
  catalogue: LapCatalogue;
  selection: LapRef[];
  /** One colour per selected lap, from `carColors`. */
  colors: string[];
  onChange: (selection: LapRef[]) => void;
  /** Optional per-car status (loading or error) shown inside that car's card. */
  renderStatus?: (ref: LapRef, index: number) => ReactNode;
};

/** Choose 2–4 laps of the session, each by driver and lap number. */
export function LapPicker({ catalogue, selection, colors, onChange, renderStatus }: LapPickerProps) {
  const replace = (index: number, ref: LapRef) => onChange(selection.map((row, i) => (i === index ? ref : row)));
  const others = (index: number) => selection.filter((_, i) => i !== index);
  const addable = selection.length < MAX_LAPS ? nextLap(catalogue, selection) : undefined;

  return <div className="track3d-picker">
    <div className="track3d-slots">
      {selection.map((ref, index) => {
        const car = index + 1;
        const lap = findLap(catalogue, ref);
        const taken = others(index);
        const driverLaps = catalogue.laps.filter(row => row.driver === ref.driver).sort((a, b) => a.lap - b.lap);
        return <div className="driver-slot track3d-slot" key={index} style={{ '--slot': colors[index] } as CSSProperties} role="group" aria-label={`Car ${car}: ${carLabel(ref)}`}>
          <span className="slot-tag">CAR {car} · {carLabel(ref)}</span>
          <button type="button" className="slot-remove" aria-label={`Remove car ${car} (${ref.driver} lap ${ref.lap})`} title={selection.length <= MIN_LAPS ? `At least ${MIN_LAPS} laps are compared` : undefined} disabled={selection.length <= MIN_LAPS} onClick={() => onChange(taken)}><X size={14} aria-hidden="true"/></button>
          <label className="track3d-field"><span className="picker-label">Driver</span>
            <select aria-label={`Car ${car} driver`} value={ref.driver} onChange={event => { const next = lapForDriver(catalogue, event.target.value, taken); if (next) replace(index, next); }}>
              {catalogue.drivers.map(driver => {
                const available = Boolean(lapForDriver(catalogue, driver.code, taken)) || driver.code === ref.driver;
                return <option key={driver.code} value={driver.code} disabled={!available}>{`${driver.code}${driver.name ? ` · ${driver.name}` : ''}${available ? '' : ' · no lap left'}`}</option>;
              })}
            </select>
          </label>
          <label className="track3d-field"><span className="picker-label">Lap</span>
            <select aria-label={`Car ${car} lap`} value={ref.lap} onChange={event => replace(index, { driver: ref.driver, lap: Number(event.target.value) })}>
              {driverLaps.map(row => {
                const chosen = taken.some(other => sameLap(other, row));
                return <option key={row.lap} value={row.lap} disabled={!isSelectable(row) || chosen}>{`${lapOptionText(row)}${chosen ? ' · already chosen' : ''}`}</option>;
              })}
            </select>
          </label>
          <div className="track3d-lap-summary">
            <b>{formatTime(lap?.lap_time_s, 3, 'No time')}</b>
            {lap && lap.labels.length > 0 && <ul className="lap-labels" aria-label={`Car ${car} lap labels`}>{lap.labels.map(label => <li key={label} className={`lap-label ${label}`}>{LAP_LABEL_TEXT[label]}</li>)}</ul>}
          </div>
          {renderStatus?.(ref, index)}
        </div>;
      })}
      {selection.length < MAX_LAPS && <button type="button" className="add-slot track3d-add" disabled={!addable} onClick={() => addable && onChange([...selection, addable])}>
        <Plus size={22} aria-hidden="true"/><b>Add a lap</b><small>{addable ? `Compare up to ${MAX_LAPS} laps` : 'No other complete lap in this session'}</small>
      </button>}
    </div>
  </div>;
}
