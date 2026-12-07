import { useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { CameraRig } from './CameraRig';
import { CornerLabels } from './CornerLabels';
import { circuitExtent, prepareCentreline, type Centreline } from './geometry';
import { textureUrl, useSurfaceTexture } from './sceneObjects';
import { TrackSurface } from './TrackSurface';
import type { SceneCar, TrackGeometry } from './types';

export type SceneProps = { track: TrackGeometry; cars: SceneCar[] };

/**
 * The 3D scene. This is the only module the section imports from the 3D stack, lazily.
 * Geometry is derived once per track (`line`, `extent`) and handed to thin components; `cars` is accepted now so
 * the section's contract doesn't change when cars are drawn.
 */
export default function Scene({ track }: SceneProps) {
  const line = useMemo(() => prepareCentreline(track.centreline, track.length_m), [track]);
  const extent = useMemo(() => circuitExtent(line), [line]);

  return <Canvas className="track3d-canvas" frameloop="demand" dpr={[1, 2]} camera={{ fov: 45, near: 1, far: extent.span * 20 }} aria-label={`3D view of ${track.circuit_name}`}>
    <color attach="background" args={['#0b0d10']}/>
    <hemisphereLight args={['#dfe9f5', '#3d4a2a', 1.1]}/>
    <directionalLight position={[0.5, 1, 0.3]} intensity={2}/>
    <Circuit track={track} line={line}/>
    <CameraRig line={line} rotationDeg={track.rotation_deg} extent={extent}/>
  </Canvas>;
}

/** Everything drawn from the track geometry. Corner numbers only when the track has corners. */
function Circuit({ track, line }: { track: TrackGeometry; line: Centreline }) {
  const tarmac = useSurfaceTexture(textureUrl('tarmac.webp'));
  return <>
    <TrackSurface line={line} widthM={track.width_m} tarmac={tarmac}/>
    {track.corners.length > 0 && <CornerLabels corners={track.corners}/>}
  </>;
}
