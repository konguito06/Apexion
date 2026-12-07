import { useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { CameraRig } from './CameraRig';
import { CornerLabels } from './CornerLabels';
import { Kerbs } from './KerbMesh';
import { circuitExtent, prepareCentreline, type Centreline, type CircuitExtent } from './geometry';
import { sceneRanges, type SceneRanges } from './ranges';
import { textureUrl, useSurfaceTexture } from './sceneObjects';
import { Surroundings } from './Surroundings';
import { TrackSurface } from './TrackSurface';
import type { SceneCar, TrackGeometry } from './types';

export type SceneProps = { track: TrackGeometry; cars: SceneCar[] };

/** Sun shadows, passed down as a prop so the phone view and the frame-rate fallback (task 10.2) can turn them off. */
const SHADOWS = true;

/**
 * The 3D scene. This is the only module the section imports from the 3D stack, lazily.
 * Geometry is derived once per track (`line`, `extent`, `ranges`) and handed to thin components. `cars` is accepted now
 * so the section's contract doesn't change when cars are drawn.
 */
export default function Scene({ track }: SceneProps) {
  const line = useMemo(() => prepareCentreline(track.centreline, track.length_m), [track]);
  const extent = useMemo(() => circuitExtent(line), [line]);
  const ranges = useMemo(() => sceneRanges(extent), [extent]);

  return <Canvas className="track3d-canvas" frameloop="demand" shadows={SHADOWS} dpr={[1, 2]} camera={{ fov: 45, near: ranges.near, far: ranges.far }} aria-label={`3D view of ${track.circuit_name}`}>
    <Circuit track={track} line={line} extent={extent} ranges={ranges}/>
    <CameraRig line={line} rotationDeg={track.rotation_deg} extent={extent} ranges={ranges}/>
  </Canvas>;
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
