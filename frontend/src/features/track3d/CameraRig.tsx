import { useLayoutEffect, useRef, type ElementRef } from 'react';
import { useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { PerspectiveCamera } from 'three';
import { frameCircuit } from './framing';
import type { Centreline, CircuitExtent } from './geometry';
import { sceneRanges } from './ranges';

export type CameraRigProps = { line: Centreline; rotationDeg: number; extent: CircuitExtent };

/**
 * Frames the whole circuit once per track, turned like the usual track map, then hands over to orbit controls.
 * Later cameras (trackside, chase) take over from here; the user's orbit isn't reset on resize.
 */
export function CameraRig({ line, rotationDeg, extent }: CameraRigProps) {
  const get = useThree(state => state.get);
  const controls = useRef<ElementRef<typeof OrbitControls>>(null);
  const ranges = sceneRanges(extent);

  useLayoutEffect(() => {
    const { camera, size, invalidate } = get();
    const perspective = camera as PerspectiveCamera;
    const framing = frameCircuit(line, rotationDeg, { fovDeg: perspective.fov, aspect: size.width / Math.max(size.height, 1) });
    perspective.position.set(...framing.position);
    perspective.near = ranges.near;
    perspective.far = ranges.far;
    perspective.updateProjectionMatrix();
    perspective.lookAt(...framing.target);
    controls.current?.target.set(...framing.target);
    controls.current?.update();
    invalidate();
  }, [get, line, rotationDeg, ranges.near, ranges.far]);

  // Damping off: with demand rendering, frames are drawn only while the user moves the view.
  return <OrbitControls ref={controls} makeDefault enableDamping={false} minDistance={ranges.minDistance} maxDistance={ranges.maxDistance} maxPolarAngle={ranges.maxPolarAngle}/>;
}
