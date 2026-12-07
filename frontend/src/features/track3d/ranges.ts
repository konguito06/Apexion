// Camera ranges sized from the circuit, so a 600 m test oval and a 7 km Spa both get sensible near/far planes and zoom.
import type { CircuitExtent } from './geometry';

export type SceneRanges = {
  near: number;
  far: number;
  minDistance: number;
  maxDistance: number;
  /** Orbit stops just above the horizon, so the camera never goes under the ground. */
  maxPolarAngle: number;
};

export function sceneRanges(extent: CircuitExtent): SceneRanges {
  const { span } = extent;
  const maxDistance = span * 2.5;
  return { near: 1, far: span * 20, minDistance: 8, maxDistance, maxPolarAngle: Math.PI * 0.47 };
}
