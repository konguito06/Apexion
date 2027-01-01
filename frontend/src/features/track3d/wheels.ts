// Wheel angles for the cars (design D10). Pure: no React and no three.js. Spin comes from the measured speed; steering
// is decoration turned from the track's curvature, and the section says so (DECORATIVE_ELEMENTS in honesty.ts).

/** The stand-in car's tyre radius: a real 720 mm tyre. The model car uses its own, measured from the file. */
export const WHEEL_RADIUS_M = 0.36;
/** The length in δ = atan(L × κ), about a modern car's wheelbase. */
export const STEERING_LENGTH_M = 3.6;
/** Front wheels never turn further than this either way. */
export const MAX_STEER_RAD = (20 * Math.PI) / 180;

const TURN = 2 * Math.PI;

/** Wheel spin in radians per second at a speed in km/h on a tyre of `radiusM`: v / r. No speed, no spin. */
export function wheelSpinRate(speedKph: number | null, radiusM = WHEEL_RADIUS_M): number {
  return speedKph === null || !Number.isFinite(speedKph) ? 0 : speedKph / 3.6 / radiusM;
}

/**
 * The wheel's roll angle after `dtS` seconds of the lap at `speedKph` on a tyre of `radiusM`: one step of ∫ v / r dt,
 * kept within one turn. A negative step (moving back through the lap) turns the wheel back.
 */
export function advanceWheelAngle(angle: number, speedKph: number | null, dtS: number, radiusM = WHEEL_RADIUS_M): number {
  if (!Number.isFinite(dtS)) return angle;
  const next = (angle + wheelSpinRate(speedKph, radiusM) * dtS) % TURN;
  return next < 0 ? next + TURN : next;
}

/**
 * Decorative front-wheel steering from the track's curvature at the car (1/m, positive in left-hand bends):
 * δ = atan(3.6 m × κ), clamped to ±20°. Positive turns the wheels left. Not measured: the source has no steering.
 */
export function steeringAngle(curvature: number): number {
  if (!Number.isFinite(curvature)) return 0;
  return Math.min(Math.max(Math.atan(STEERING_LENGTH_M * curvature), -MAX_STEER_RAD), MAX_STEER_RAD);
}
