import { useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { Line, OrbitControls } from '@react-three/drei';
import type { SceneCar, TrackGeometry } from './types';

export type SceneProps = { track: TrackGeometry; cars: SceneCar[] };

/** Track point (metres, z up) to three.js (y up): (x, y, z) → (x, z, −y). */
const toThree = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];

/**
 * The 3D scene. This is the only module that imports the 3D stack; Track3DSection loads it lazily.
 * Placeholder until the track, environment and cars arrive (tasks 6–9): the centreline as a thin line, with orbit controls.
 * `cars` is accepted now so the section's contract doesn't change when cars are drawn.
 */
export default function Scene({ track }: SceneProps) {
  const { points, centre, span } = useMemo(() => {
    const line = track.centreline.map(point => toThree(point.x, point.y, point.z));
    if (line.length) line.push(line[0]); // the centreline is closed
    const xs = line.map(point => point[0]);
    const zs = line.map(point => point[2]);
    const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    return { points: line, centre: [(minX + maxX) / 2, 0, (minZ + maxZ) / 2] as [number, number, number], span: Math.max(maxX - minX, maxZ - minZ, 100) };
  }, [track]);

  return <Canvas className="track3d-canvas" frameloop="demand" camera={{ position: [centre[0], span * 0.9, centre[2] + span * 0.6], fov: 45, near: 1, far: span * 20 }} aria-label={`3D view of ${track.circuit_name}`}>
    <color attach="background" args={['#0b0d10']}/>
    {points.length > 1 && <Line points={points} color="#c4c7cd" lineWidth={2}/>}
    <OrbitControls makeDefault target={centre} enableDamping={false}/>
  </Canvas>;
}
