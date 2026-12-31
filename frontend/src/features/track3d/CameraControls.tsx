import { CAMERA_MODES, cornerName, tracksideAvailable, type CameraMode } from './camera';
import type { Corner, SceneCar } from './types';

export type CameraControlsProps = {
  mode: CameraMode;
  onModeChange: (mode: CameraMode) => void;
  corners: Corner[];
  /** Index into `corners` of the trackside camera's corner. */
  cornerIndex: number;
  onCornerChange: (index: number) => void;
  cars: SceneCar[];
  /** The chosen car: trackside and chase follow it. */
  carKey: string | null;
  onCarChange: (key: string) => void;
};

/** Camera, corner (trackside only) and the car to follow, as labelled selects in the control bar. */
export function CameraControls({ mode, onModeChange, corners, cornerIndex, onCornerChange, cars, carKey, onCarChange }: CameraControlsProps) {
  const trackside = tracksideAvailable(corners);
  return <div className="track3d-controls track3d-camera" role="group" aria-label="Camera">
    <label className="track3d-control">
      <span>Camera</span>
      <select value={mode} onChange={event => onModeChange(event.target.value as CameraMode)} aria-label="Camera">
        {CAMERA_MODES.map(option => <option key={option.mode} value={option.mode} disabled={option.mode === 'trackside' && !trackside}>
          {option.mode === 'trackside' && !trackside ? `${option.label} (no corner data)` : option.label}
        </option>)}
      </select>
    </label>
    {mode === 'trackside' && trackside && <label className="track3d-control">
      <span>Corner</span>
      <select value={cornerIndex} onChange={event => onCornerChange(Number(event.target.value))} aria-label="Trackside corner">
        {corners.map((corner, index) => <option key={`${corner.number}${corner.letter}-${corner.distance_m}`} value={index}>{cornerName(corner)}</option>)}
      </select>
    </label>}
    <label className="track3d-control">
      <span>Follow</span>
      <select value={carKey ?? ''} onChange={event => onCarChange(event.target.value)} aria-label="Car to follow" disabled={cars.length === 0}>
        {cars.map(car => <option key={car.key} value={car.key}>{car.label}</option>)}
      </select>
    </label>
  </div>;
}
