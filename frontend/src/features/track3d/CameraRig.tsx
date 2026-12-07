import { useCallback, useLayoutEffect, useMemo, useRef, type ElementRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { PerspectiveCamera } from 'three';
import {
  carLookPoint, chasePose, copyVec, dampFactor, distanceBetween, easeInOut, emptyPose, FOLLOW_RATE, mixPose, mixVec,
  tracksidePose, TRANSITION_S, vec3, type CameraChoice, type CameraMode, type CameraPose,
} from './camera';
import { frameCircuit } from './framing';
import type { Centreline, CircuitExtent } from './geometry';
import { carTime, type PlaybackTime } from './playback';
import { emptyPlacement, placeAtTime } from './placement';
import { targetBounds, targetCorrection, type SceneRanges } from './ranges';
import type { SceneCar } from './types';

export type CameraRigProps = {
  line: Centreline;
  rotationDeg: number;
  extent: CircuitExtent;
  ranges: SceneRanges;
  widthM: number;
  camera: CameraChoice;
  /** The chosen car (trackside and chase follow it), or null before any lap has loaded. */
  follow: SceneCar | null;
  playback: PlaybackTime;
  /** Camera changes are instant instead of animated. */
  reducedMotion: boolean;
};

/** Below this (metres), smoothing has caught up and no more frames are needed. */
const SETTLED_M = 0.01;
/** The longest step one frame may take, so a frame after a long idle doesn't skip a transition. */
const MAX_FRAME_S = 0.1;

/** Per-camera state kept between frames; nothing in the frame loop allocates. */
type RigState = {
  active: CameraMode;
  /** The orbit view to return to: the initial framing, or wherever the user left it. */
  orbit: CameraPose;
  /** A camera change in progress: the pose it started from and how far it has gone. */
  transition: { from: CameraPose; elapsed: number } | null;
  /** The following cameras' smoothed offsets from the car's look point (chase), or smoothed look target (trackside). */
  offset: CameraPose;
  look: CameraPose['target'];
  /** False until the following camera has its first car position since the change. */
  primed: boolean;
  /** Scratch poses: the camera's exact place this frame (`goal`), after smoothing (`desired`), and as drawn (`applied`). */
  goal: CameraPose;
  desired: CameraPose;
  applied: CameraPose;
  car: CameraPose['target'];
  placement: ReturnType<typeof emptyPlacement>;
};

/**
 * The cameras (design D12):
 * - orbit (the default): frames the whole circuit once per track, turned like the usual track map, then hands over to
 *   orbit controls; the user's view isn't reset on resize, and coming back to orbit returns to it;
 * - trackside: stands outside the chosen corner at spectator height and turns to follow the chosen car;
 * - chase: behind and above the chosen car, smoothed.
 * Changes between cameras animate, or are instant when the user prefers reduced motion. In every camera the orbit
 * controls' target is kept on what the camera looks at, because the sun's shadow frustum follows it.
 */
export function CameraRig({ line, rotationDeg, extent, ranges, widthM, camera: choice, follow, playback, reducedMotion }: CameraRigProps) {
  const get = useThree(state => state.get);
  const invalidate = useThree(state => state.invalidate);
  const controls = useRef<ElementRef<typeof OrbitControls>>(null);
  const bounds = useMemo(() => targetBounds(extent), [extent]);
  const correction = useRef({ x: 0, y: 0, z: 0 });
  const rig = useRef<RigState>({
    active: 'orbit', orbit: emptyPose(), transition: null, offset: emptyPose(), look: vec3(), primed: false,
    goal: emptyPose(), desired: emptyPose(), applied: emptyPose(), car: vec3(), placement: emptyPlacement(),
  });

  useLayoutEffect(() => {
    const { camera, size, invalidate: redraw } = get();
    const perspective = camera as PerspectiveCamera;
    const framing = frameCircuit(line, rotationDeg, { fovDeg: perspective.fov, aspect: size.width / Math.max(size.height, 1) });
    perspective.near = ranges.near;
    perspective.far = ranges.far;
    perspective.updateProjectionMatrix();
    const orbit = rig.current.orbit;
    [orbit.position.x, orbit.position.y, orbit.position.z] = framing.position;
    [orbit.target.x, orbit.target.y, orbit.target.z] = framing.target;
    if (rig.current.active === 'orbit') {
      perspective.position.set(...framing.position);
      perspective.lookAt(...framing.target);
      controls.current?.target.set(...framing.target);
      controls.current?.update();
    }
    redraw();
  }, [get, line, rotationDeg, ranges.near, ranges.far]);

  // A new camera, corner or car: start a transition from wherever the camera is now.
  const cornerDistance = choice.corner?.distance_m ?? null;
  const followKey = follow?.key ?? null;
  useLayoutEffect(() => {
    const state = rig.current;
    const orbit = controls.current;
    const { camera } = get();
    if (choice.mode === 'orbit' && state.active === 'orbit') return;
    const from = emptyPose();
    copyVec(camera.position, from.position);
    if (orbit) copyVec(orbit.target, from.target);
    if (state.active === 'orbit') { copyVec(from.position, state.orbit.position); copyVec(from.target, state.orbit.target); }
    state.active = choice.mode;
    state.primed = false;
    state.transition = reducedMotion ? null : { from, elapsed: 0 };
    if (orbit) orbit.enabled = false;
    if (choice.mode === 'orbit' && reducedMotion) finishOrbit(state, camera, orbit);
    invalidate();
  }, [choice.mode, cornerDistance, followKey, reducedMotion, get, invalidate]);

  useFrame((frame, delta) => {
    const state = rig.current;
    if (state.active === 'orbit' && !state.transition) return;
    const dt = Math.min(delta, MAX_FRAME_S);
    const orbit = controls.current;
    const { goal, desired, applied, car } = state;

    // Where the chosen car is now (same placement as the drawn car), if it is on the track.
    let carShown = false;
    const trace = follow?.trace;
    if (trace && state.active !== 'orbit') {
      const placement = placeAtTime(trace.position, carTime(playback.state, trace.position, trace.lap_time_s), state.placement);
      if (placement.visibility === 'shown') { carLookPoint(line, placement.distance, car); carShown = true; }
    }

    let moving = false;
    if (state.active === 'orbit') {
      copyVec(state.orbit.position, desired.position);
      copyVec(state.orbit.target, desired.target);
    } else if (state.active === 'trackside' && !choice.corner) {
      copyVec(frame.camera.position, desired.position);
      if (orbit) copyVec(orbit.target, desired.target);
    } else if (state.active === 'trackside' && choice.corner) {
      tracksidePose(line, choice.corner, widthM, desired);
      // Look at the corner until the car is known, then turn smoothly to follow it.
      if (!state.primed) { copyVec(carShown ? car : desired.target, state.look); state.primed = true; }
      if (carShown) {
        mixVec(state.look, car, dampFactor(FOLLOW_RATE, dt), state.look);
        moving = distanceBetween(state.look, car) > SETTLED_M;
      }
      copyVec(state.look, desired.target);
    } else if (state.active === 'chase') {
      if (carShown) {
        // Smooth the camera's offset from the car, not its position, so it never falls behind at speed.
        chasePose(line, state.placement.distance, goal);
        if (!state.primed) {
          subtract(goal.position, car, state.offset.position);
          subtract(goal.target, car, state.offset.target);
          state.primed = true;
        }
        const f = dampFactor(FOLLOW_RATE, dt);
        moving = towardsOffset(state.offset.position, goal.position, car, f) > SETTLED_M;
        moving = towardsOffset(state.offset.target, goal.target, car, f) > SETTLED_M || moving;
        add(car, state.offset.position, desired.position);
        add(car, state.offset.target, desired.target);
      } else if (state.primed) {
        // The car is hidden (no data, pit lane): hold the last view.
        copyVec(applied.position, desired.position);
        copyVec(applied.target, desired.target);
      } else {
        copyVec(frame.camera.position, desired.position);
        if (orbit) copyVec(orbit.target, desired.target);
      }
    }

    if (state.transition) {
      state.transition.elapsed += dt;
      const s = state.transition.elapsed / TRANSITION_S;
      mixPose(state.transition.from, desired, easeInOut(s), applied);
      if (s >= 1) state.transition = null;
      moving = true;
    } else {
      copyVec(desired.position, applied.position);
      copyVec(desired.target, applied.target);
    }

    frame.camera.position.set(applied.position.x, applied.position.y, applied.position.z);
    frame.camera.lookAt(applied.target.x, applied.target.y, applied.target.z);
    orbit?.target.set(applied.target.x, applied.target.y, applied.target.z);
    if (state.active === 'orbit' && !state.transition) finishOrbit(state, frame.camera, orbit);
    if (moving) invalidate();
  });

  // Panning stops over the circuit, so the ground, fog and sky always surround the view.
  const keepTargetInBounds = useCallback(() => {
    const orbit = controls.current;
    if (!orbit || !orbit.enabled) return;
    const shift = targetCorrection(orbit.target, bounds, correction.current);
    if (shift.x === 0 && shift.y === 0 && shift.z === 0) return;
    orbit.target.set(orbit.target.x + shift.x, orbit.target.y + shift.y, orbit.target.z + shift.z);
    orbit.object.position.set(orbit.object.position.x + shift.x, orbit.object.position.y + shift.y, orbit.object.position.z + shift.z);
  }, [bounds]);

  // Damping off: with demand rendering, frames are drawn only while the user moves the view.
  return <OrbitControls ref={controls} makeDefault enableDamping={false} screenSpacePanning={false} onChange={keepTargetInBounds}
    minDistance={ranges.minDistance} maxDistance={ranges.maxDistance} maxPolarAngle={ranges.maxPolarAngle}/>;
}

type OrbitLike = { enabled: boolean; target: { set(x: number, y: number, z: number): unknown }; update(): unknown } | null;
type CameraLike = { position: { set(x: number, y: number, z: number): unknown }; lookAt(x: number, y: number, z: number): void };

/** Back in orbit: put the camera on the saved orbit view and hand control back to the user. */
function finishOrbit(state: RigState, camera: CameraLike, orbit: OrbitLike) {
  const { position, target } = state.orbit;
  camera.position.set(position.x, position.y, position.z);
  camera.lookAt(target.x, target.y, target.z);
  if (!orbit) return;
  orbit.target.set(target.x, target.y, target.z);
  orbit.enabled = true;
  orbit.update();
}

type V = CameraPose['target'];
const subtract = (a: V, b: V, out: V) => { out.x = a.x - b.x; out.y = a.y - b.y; out.z = a.z - b.z; return out; };
const add = (a: V, b: V, out: V) => { out.x = a.x + b.x; out.y = a.y + b.y; out.z = a.z + b.z; return out; };
/** Moves an offset from `car` a share `f` of the way to the offset `goal − car`; returns how far it still is. */
function towardsOffset(offset: V, goal: V, car: V, f: number): number {
  offset.x += (goal.x - car.x - offset.x) * f;
  offset.y += (goal.y - car.y - offset.y) * f;
  offset.z += (goal.z - car.z - offset.z) * f;
  return Math.hypot(goal.x - car.x - offset.x, goal.y - car.y - offset.y, goal.z - car.z - offset.z);
}
