// Scene sizes derived from the circuit, so a 600 m test oval and a 7 km Spa both get sensible camera planes, zoom,
// fog, sky and ground. Pure, so the relations between them (camera inside the sky, ground edge inside the fog) are tested.
import type { CircuitExtent } from './geometry';

export type SceneRanges = {
  near: number;
  far: number;
  minDistance: number;
  maxDistance: number;
  /** Orbit stops just above the horizon, so the camera never goes under the ground. */
  maxPolarAngle: number;
  /** Fog distances from the camera: the far side of the circuit stays clear, the ground's edge disappears. */
  fogNear: number;
  fogFar: number;
  /** The ground plane: a square this wide around the circuit's centre, 1 m below its lowest point (three.js y). */
  groundSize: number;
  groundY: number;
  /** Half-size of the procedural sky's box, centred on the circuit. */
  skyDistance: number;
};

/** Grass verges reach this far from the centreline on each side (D11). */
export const VERGE_OUTER_M = 40;
/** The verge's outer edge sits this much lower than the track, so it slopes gently away. */
export const VERGE_DROP_M = 0.6;
/** The sun's shadow camera covers a square this wide around the camera target, so shadows stay crisp on any circuit. */
export const SHADOW_SPAN_M = 200;

export function sceneRanges(extent: CircuitExtent): SceneRanges {
  const { span } = extent;
  return {
    near: 1,
    far: span * 20,
    minDistance: 8,
    maxDistance: span * 2.5,
    maxPolarAngle: Math.PI * 0.47,
    fogNear: span * 1.5,
    fogFar: span * 5,
    groundSize: span * 16,
    groundY: extent.minZ - 1,
    skyDistance: span * 8,
  };
}

/** Where the orbit target may go: over the circuit (plus a margin), between the ground and a little above the highest point. */
export type TargetBounds = { centreX: number; centreZ: number; radius: number; minY: number; maxY: number };

export function targetBounds(extent: CircuitExtent): TargetBounds {
  return { centreX: extent.centreX, centreZ: -extent.centreY, radius: extent.radius + 200, minY: extent.minZ - 1, maxY: extent.maxZ + 50 };
}

type Vec = { x: number; y: number; z: number };

/**
 * How far to move a panned orbit target (three.js coordinates) to bring it back inside the bounds, written into `out`
 * (zero when it is inside). The camera moves by the same amount, so the view doesn't swing.
 */
export function targetCorrection(target: Vec, bounds: TargetBounds, out: Vec): Vec {
  const dx = target.x - bounds.centreX, dz = target.z - bounds.centreZ;
  const distance = Math.hypot(dx, dz);
  const scale = distance > bounds.radius ? bounds.radius / distance : 1;
  out.x = bounds.centreX + dx * scale - target.x;
  out.z = bounds.centreZ + dz * scale - target.z;
  out.y = Math.min(Math.max(target.y, bounds.minY), bounds.maxY) - target.y;
  return out;
}
