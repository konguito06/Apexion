import { useMemo, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { CameraRig } from './CameraRig';
import { Cars } from './Cars';
import { CarStatusList, type CarStatus } from './CarStatusList';
import { CornerLabels } from './CornerLabels';
import { sceneLabel } from './honesty';
import { Kerbs } from './KerbMesh';
import { circuitExtent, prepareCentreline, type Centreline, type CircuitExtent } from './geometry';
import { longestLap, type PlaybackTime } from './playback';
import { sceneRanges, type SceneRanges } from './ranges';
import { textureUrl, useSurfaceTexture } from './sceneObjects';
import { Surroundings } from './Surroundings';
import { TrackSurface } from './TrackSurface';
import type { SceneCar, TrackGeometry } from './types';
import { usePreviewClock } from './usePreviewClock';

/** `playback` is the moment the cars show; the section owns it so its controls can drive it (see playback.ts). */
export type SceneProps = { track: TrackGeometry; cars: SceneCar[]; playback: PlaybackTime };

/** Sun shadows, passed down as a prop so the phone view and the frame-rate fallback (task 10.2) can turn them off. */
const SHADOWS = true;

/**
 * The 3D scene. This is the only module the section imports from the 3D stack, lazily.
 * Geometry is derived once per track (`line`, `extent`, `ranges`) and handed to thin components. Cars whose trace
 * has loaded are drawn and placed at the `playback` moment; hidden cars are named in a list over the view.
 */
export default function Scene({ track, cars, playback }: SceneProps) {
  const line = useMemo(() => prepareCentreline(track.centreline, track.length_m), [track]);
  const extent = useMemo(() => circuitExtent(line), [line]);
  const ranges = useMemo(() => sceneRanges(extent), [extent]);
  const [statuses, setStatuses] = useState<CarStatus[]>([]);
  // TEMPORARY until the playback controls (task 8.1): loop through the longest loaded lap so the cars move.
  const previewDuration = useMemo(() => longestLap(cars), [cars]);
  usePreviewClock(playback, previewDuration);

  return <>
    <Canvas className="track3d-canvas" frameloop="demand" shadows={SHADOWS} dpr={[1, 2]} camera={{ fov: 45, near: ranges.near, far: ranges.far }} aria-label={sceneLabel(track.circuit_name)}>
      <Circuit track={track} line={line} extent={extent} ranges={ranges}/>
      <Cars cars={cars} line={line} playback={playback} shadows={SHADOWS} onStatus={setStatuses}/>
      <CameraRig line={line} rotationDeg={track.rotation_deg} extent={extent} ranges={ranges}/>
    </Canvas>
    <CarStatusList statuses={statuses}/>
  </>;
}

/** Everything drawn from the track geometry. Kerbs and corner numbers only when the track has corners. */
function Circuit({ track, line, extent, ranges }: { track: TrackGeometry; line: Centreline; extent: CircuitExtent; ranges: SceneRanges }) {
  const tarmac = useSurfaceTexture(textureUrl('tarmac.webp'));
  const grass = useSurfaceTexture(textureUrl('grass.webp'));
  return <>
    <Surroundings line={line} extent={extent} ranges={ranges} widthM={track.width_m} grass={grass} shadows={SHADOWS}/>
    <TrackSurface line={line} widthM={track.width_m} tarmac={tarmac}/>
    {track.corners.length > 0 && <>
      <Kerbs line={line} corners={track.corners} widthM={track.width_m}/>
      <CornerLabels corners={track.corners}/>
    </>}
  </>;
}
