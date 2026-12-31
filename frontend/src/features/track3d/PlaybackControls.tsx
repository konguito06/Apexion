import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Pause, Play } from 'lucide-react';
import { PLAYBACK_SPEEDS, type PlaybackClock, type PlaybackSpeed } from './clock';
import { formatPlaybackValue, type PlaybackMode } from './playback';
import { SHORTCUT_HINT } from './shortcuts';

export type PlaybackControlsProps = { clock: PlaybackClock };

const speedText = (speed: number) => `${speed}×`;

/** Slider granularity when dragged; the arrow keys move by the shortcut steps instead (1 s, 50 m). */
const SLIDER_STEP: Record<PlaybackMode, number> = { time: 0.1, distance: 1 };

const MODES: { mode: PlaybackMode; label: string; title: string }[] = [
  { mode: 'time', label: 'Time', title: 'Each car where it was that many seconds into its lap, so the gaps show' },
  { mode: 'distance', label: 'Distance', title: 'Every car at the same distance along its lap' },
];

/**
 * The control bar under the 3D view: play/pause, speed, the time/distance switch and the slider. Those re-render only
 * when the clock's status changes; the moving value is written straight into the slider and the readout from a
 * playback subscription, so playing doesn't re-render React.
 */
export function PlaybackControls({ clock }: PlaybackControlsProps) {
  const status = useSyncExternalStore(clock.subscribe, clock.getStatus);
  const slider = useRef<HTMLInputElement>(null);
  const readout = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const { playback } = clock;
    const show = () => {
      const { mode, value } = playback.state;
      const text = formatPlaybackValue(mode, value);
      if (slider.current) {
        slider.current.value = String(value);
        slider.current.setAttribute('aria-valuetext', text);
      }
      if (readout.current) readout.current.textContent = `${text} / ${formatPlaybackValue(mode, status.end)}`;
    };
    show();
    return playback.subscribe(show);
  }, [clock, status.end, status.mode]);

  const disabled = !(status.end > 0);
  return <div className="track3d-controls" role="group" aria-label="Playback">
    <button type="button" className="track3d-play" onClick={clock.toggle} disabled={disabled} aria-label={status.playing ? 'Pause' : 'Play'}>
      {status.playing ? <Pause size={15} aria-hidden="true"/> : <Play size={15} aria-hidden="true"/>}
    </button>
    <div className="track3d-slider">
      <input ref={slider} type="range" min={0} max={status.end} step={SLIDER_STEP[status.mode]} defaultValue={0} disabled={disabled}
        aria-label={status.mode === 'time' ? 'Playback time' : 'Playback distance'} onChange={event => clock.seek(Number(event.target.value))}/>
      <span ref={readout} className="track3d-readout" aria-hidden="true"/>
    </div>
    <div className="track3d-modes" role="group" aria-label="Slider mode">
      {MODES.map(({ mode, label, title }) => <button key={mode} type="button" aria-pressed={status.mode === mode} className={status.mode === mode ? 'active' : undefined}
        title={title} onClick={() => clock.setMode(mode)}>{label}</button>)}
    </div>
    <label className="track3d-control">
      <span>Speed</span>
      <select value={status.speed} onChange={event => clock.setSpeed(Number(event.target.value) as PlaybackSpeed)} aria-label="Playback speed">
        {PLAYBACK_SPEEDS.map(speed => <option key={speed} value={speed}>{speedText(speed)}</option>)}
      </select>
    </label>
    <p className="track3d-shortcuts">{SHORTCUT_HINT}</p>
  </div>;
}
