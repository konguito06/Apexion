import { describe, expect, it } from 'vitest';
import { advanceWheelAngle, MAX_STEER_RAD, steeringAngle, wheelSpinRate, WHEEL_RADIUS_M } from './wheels';

const deg = (radians: number) => (radians * 180) / Math.PI;

describe('wheel spin', () => {
  it('turns at v / r from the measured speed', () => {
    expect(WHEEL_RADIUS_M).toBe(0.36);
    expect(wheelSpinRate(100)).toBeCloseTo(100 / 3.6 / 0.36, 9); // about 77 rad/s
    expect(wheelSpinRate(0)).toBe(0);
  });

  it('rolls on the tyre radius it is given (the model car\'s own)', () => {
    expect(wheelSpinRate(100, 0.4)).toBeCloseTo(100 / 3.6 / 0.4, 9);
    expect(advanceWheelAngle(0, 36, 0.04, 0.4)).toBeCloseTo(10 * 0.04 / 0.4, 9); // 10 m/s for 40 ms: 1 rad
    expect(advanceWheelAngle(0, 36, 0.036)).toBeCloseTo(advanceWheelAngle(0, 36, 0.036, WHEEL_RADIUS_M), 12);
  });

  it('does not spin without a speed', () => {
    expect(wheelSpinRate(null)).toBe(0);
    expect(advanceWheelAngle(1.2, null, 0.5)).toBe(1.2);
  });

  it('integrates over the step and stays within one turn', () => {
    expect(advanceWheelAngle(0, 36, 0.036)).toBeCloseTo(10 * 0.036 / 0.36, 9); // 10 m/s for 36 ms: 1 rad
    const angle = advanceWheelAngle(0, 300, 1);
    expect(angle).toBeGreaterThanOrEqual(0);
    expect(angle).toBeLessThan(2 * Math.PI);
    expect(angle).toBeCloseTo((300 / 3.6 / 0.36) % (2 * Math.PI), 9);
  });

  it('turns back when moving back through the lap, and holds still when paused', () => {
    expect(advanceWheelAngle(0.5, 36, -0.036)).toBeCloseTo(2 * Math.PI - 0.5, 9);
    expect(advanceWheelAngle(0.5, 300, 0)).toBe(0.5);
    expect(advanceWheelAngle(0.5, 300, Number.NaN)).toBe(0.5);
  });
});

describe('decorative steering', () => {
  it('is straight on a straight', () => {
    expect(steeringAngle(0)).toBe(0);
  });

  it('turns by atan(3.6 m × curvature), left in left-hand bends', () => {
    expect(steeringAngle(1 / 100)).toBeCloseTo(Math.atan(0.036), 12); // about 2°
    expect(steeringAngle(-1 / 100)).toBeCloseTo(-Math.atan(0.036), 12);
    expect(deg(steeringAngle(1 / 10))).toBeCloseTo(deg(Math.atan(0.36)), 9); // a 10 m hairpin: about 19.8°
  });

  it('is clamped to ±20°', () => {
    expect(deg(MAX_STEER_RAD)).toBeCloseTo(20, 12);
    expect(steeringAngle(1 / 5)).toBe(MAX_STEER_RAD);
    expect(steeringAngle(-1)).toBe(-MAX_STEER_RAD);
  });

  it('stays straight on a missing curvature', () => {
    expect(steeringAngle(Number.NaN)).toBe(0);
  });
});
