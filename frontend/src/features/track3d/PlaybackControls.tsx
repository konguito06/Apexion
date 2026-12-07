import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Pause, Play } from 'lucide-react';
import { PLAYBACK_SPEEDS, type PlaybackClock, type PlaybackSpeed } from './clock';
import { formatPlaybackValue } from './playback';
import { SHORTCUT_HINT } from './shortcuts';

export type PlaybackControlsProps = { clock: PlaybackClock };

const speedText = (speed: number) => `${speed}×`;

/**
 * The control bar under the 3D view. Play/pause, speed and mode re-render only when they change (the clock's status);
 * the moving value is written straight into the DOM from a playback subscription, so playing doesn't re-render React.
 */
export function PlaybackControls({ clock }: PlaybackControlsProps) {
  const status = useSyncExternalStore(clock.subscribe, clock.getStatus);
  const readout = useRef<HTMLOutputElement>(null);

  useEffect(() => {
    const { playback } = clock;
    const show = () => {
      if (readout.current) readout.current.textContent = `${formatPlaybackValue(playback.state.mode, playback.state.value)} / ${formatPlaybackValue(playback.state.mode, status.end)}`;
    };
    show();
    return playback.subscribe(show);
  }, [clock, status.end]);

  const disabled = !(status.end > 0);
  return <div className="track3d-controls" role="group" aria-label="Playback">
    <button type="button" className="track3d-play" onClick={clock.toggle} disabled={disabled} aria-label={status.playing ? 'Pause' : 'Play'}>
      {status.playing ? <Pause size={15} aria-hidden="true"/> : <Play size={15} aria-hidden="true"/>}
    </button>
    <label className="track3d-control">
      <span>Speed</span>
      <select value={status.speed} onChange={event => clock.setSpeed(Number(event.target.value) as PlaybackSpeed)} aria-label="Playback speed">
        {PLAYBACK_SPEEDS.map(speed => <option key={speed} value={speed}>{speedText(speed)}</option>)}
      </select>
    </label>
    <output ref={readout} className="track3d-readout" aria-label="Playback position" aria-live="off"/>
    <p className="track3d-shortcuts">{SHORTCUT_HINT}</p>
  </div>;
}
