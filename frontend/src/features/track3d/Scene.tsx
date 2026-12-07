import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';

/**
 * The 3D scene. This is the only module that imports the 3D stack; Track3DSection loads it lazily.
 * Placeholder until the track, environment and cars arrive (tasks 6–9): an empty ground grid with orbit controls.
 */
export default function Scene() {
  return <Canvas className="track3d-canvas" frameloop="demand" camera={{ position: [0, 600, 900], fov: 45, near: 1, far: 20000 }} aria-label="3D track view">
    <color attach="background" args={['#0b0d10']}/>
    <gridHelper args={[2000, 40, '#3a3d45', '#24262c']}/>
    <OrbitControls makeDefault enableDamping={false}/>
  </Canvas>;
}
