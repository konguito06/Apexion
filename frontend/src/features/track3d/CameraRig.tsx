import { useCallback, useLayoutEffect, useMemo, useRef, type ElementRef } from 'react';
import { useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { PerspectiveCamera } from 'three';
import { frameCircuit } from './framing';
import type { Centreline, CircuitExtent } from './geometry';
import { targetBounds, targetCorrection, type SceneRanges } from './ranges';

export type CameraRigProps = { line: Centreline; rotationDeg: number; extent: CircuitExtent; ranges: SceneRanges };

/**
 * Frames the whole circuit once per track, turned like the usual track map, then hands over to orbit controls.
 * Later cameras (trackside, chase) take over from here; the user's orbit isn't reset on resize.
 */
export function CameraRig({ line, rotationDeg, extent, ranges }: CameraRigProps) {
  const get = useThree(state => state.get);
  const controls = useRef<ElementRef<typeof OrbitControls>>(null);
  const bounds = useMemo(() => targetBounds(extent), [extent]);
  const correction = useRef({ x: 0, y: 0, z: 0 });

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

  // Panning stops over the circuit, so the ground, fog and sky always surround the view.
  const keepTargetInBounds = useCallback(() => {
    const orbit = controls.current;
    if (!orbit) return;
    const shift = targetCorrection(orbit.target, bounds, correction.current);
    if (shift.x === 0 && shift.y === 0 && shift.z === 0) return;
    orbit.target.set(orbit.target.x + shift.x, orbit.target.y + shift.y, orbit.target.z + shift.z);
    orbit.object.position.set(orbit.object.position.x + shift.x, orbit.object.position.y + shift.y, orbit.object.position.z + shift.z);
  }, [bounds]);

  // Damping off: with demand rendering, frames are drawn only while the user moves the view.
  return <OrbitControls ref={controls} makeDefault enableDamping={false} screenSpacePanning={false} onChange={keepTargetInBounds}
    minDistance={ranges.minDistance} maxDistance={ranges.maxDistance} maxPolarAngle={ranges.maxPolarAngle}/>;
}
