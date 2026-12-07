import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Group, Sprite, SpriteMaterial } from 'three';
import type { CarStatus } from './CarStatusList';
import { emptySample, sampleCentreline, type Centreline } from './geometry';
import { carTime, type PlaybackTime } from './playback';
import {
  channelsAt, emptyChannels, emptyPlacement, headingFromTangent, labelRows, markOverlaps, pitchFromSlope, placeAtTime,
  type CarVisibility, type ChannelValues, type Placement,
} from './placement';
import { labelTexture } from './sceneObjects';
import { buildStandInCar, createStandInParts, disposeStandInParts, poseWheels, setCarOverlapped, type CarBody, type StandInParts } from './standInCar';
import type { LapTrace, SceneCar } from './types';
import { advanceWheelAngle, steeringAngle } from './wheels';

/** Label height as a fraction of the viewport (constant on screen, like the corner numbers). */
const LABEL_SCREEN_HEIGHT = 0.03;
/** The label's anchor above the car, and how far (in label heights) each stacked label is lifted above the last. */
const LABEL_HEIGHT_M = 1.5;
const LABEL_ROW_STEP = 1.15;

/** One car's three.js objects and its per-frame state, created by <Car> and updated by the shared frame loop. */
type CarRig = {
  root: Group;
  body: CarBody;
  label: Sprite;
  /** The lap time shown this frame and the last, for wheel spin. */
  time: number;
  lastTime: number;
  placement: Placement;
  channels: ChannelValues;
  /** Accumulated wheel roll, ∫ v / r dt over the lap time shown. */
  wheelAngle: number;
  overlapped: boolean;
  labelRow: number;
  dispose(): void;
};

type TracedCar = SceneCar & { trace: LapTrace };

const NOT_REGISTERED: Placement = { visibility: 'no_data', distance: Number.NaN, nearestGap: Infinity };

export type CarsProps = {
  cars: SceneCar[];
  line: Centreline;
  /** Read every frame; each change asks for one frame. */
  playback: PlaybackTime;
  shadows: boolean;
  /** Called when a car is added or removed, or is hidden or shown again; never on every frame. */
  onStatus: (statuses: CarStatus[]) => void;
};

/**
 * The cars, placed on the centreline from their own samples (design D9). One frame loop places every car first, then
 * turns its wheels (spin from the measured speed, decorative steering from the track's curvature, D10), marks cars
 * within 6 m of each other semi-transparent and stacks their labels. Nothing in the loop allocates, apart
 * from the status report when a car is hidden or shown again.
 */
export function Cars({ cars, line, playback, shadows, onStatus }: CarsProps) {
  const invalidate = useThree(state => state.invalidate);
  const drawn = useMemo(() => cars.filter((car): car is TracedCar => car.trace !== null), [cars]);
  const parts = useMemo(() => createStandInParts(), []);
  useEffect(() => () => disposeStandInParts(parts), [parts]);

  const rigs = useRef(new Map<string, CarRig>());
  const register = useCallback((key: string, rig: CarRig | null) => {
    if (rig) rigs.current.set(key, rig); else rigs.current.delete(key);
    invalidate();
  }, [invalidate]);

  // Scratch space for the frame loop, plus the status last reported, so a report only goes out on a change.
  const frame = useRef({ sample: emptySample(), placements: [] as Placement[], overlaps: [] as boolean[], rows: [] as number[], reported: [] as CarVisibility[], dirty: true });
  const report = useRef(onStatus);
  useLayoutEffect(() => { report.current = onStatus; }, [onStatus]);
  useEffect(() => { frame.current.dirty = true; invalidate(); }, [drawn, invalidate]);
  useEffect(() => playback.subscribe(invalidate), [playback, invalidate]);

  useFrame(() => {
    const scratch = frame.current;
    const { sample, placements, overlaps, rows, reported } = scratch;
    placements.length = drawn.length;
    for (let i = 0; i < drawn.length; i += 1) {
      const rig = rigs.current.get(drawn[i].key);
      if (!rig) { placements[i] = NOT_REGISTERED; continue; }
      const position = drawn[i].trace.position;
      rig.time = carTime(playback.state, position);
      placements[i] = placeAtTime(position, rig.time, rig.placement);
    }
    markOverlaps(placements, line.length, overlaps);
    labelRows(placements, line.length, rows);

    let changed = scratch.dirty || reported.length !== drawn.length;
    for (let i = 0; i < drawn.length; i += 1) {
      const rig = rigs.current.get(drawn[i].key);
      const visibility = placements[i].visibility;
      if (reported[i] !== visibility) changed = true;
      if (!rig) continue;
      const shown = visibility === 'shown';
      rig.root.visible = shown;
      if (shown) {
        sampleCentreline(line, placements[i].distance, sample);
        rig.root.position.set(sample.x, sample.z, -sample.y); // track frame → three.js, as toThree
        rig.root.rotation.set(0, headingFromTangent(sample.tx, sample.ty), pitchFromSlope(sample.slope));
        const speed = channelsAt(drawn[i].trace.car, rig.time, rig.channels).speed_kph;
        rig.wheelAngle = advanceWheelAngle(rig.wheelAngle, speed, rig.time - rig.lastTime);
        poseWheels(rig.body, rig.wheelAngle, steeringAngle(sample.curvature));
      }
      rig.lastTime = rig.time;
      if (overlaps[i] !== rig.overlapped) { rig.overlapped = overlaps[i]; setCarOverlapped(rig.body, rig.overlapped); }
      if (rows[i] !== rig.labelRow) { rig.labelRow = rows[i]; rig.label.center.set(0.5, -rows[i] * LABEL_ROW_STEP); }
    }
    if (changed) {
      scratch.dirty = false;
      reported.length = drawn.length;
      for (let i = 0; i < drawn.length; i += 1) reported[i] = placements[i].visibility;
      report.current(drawn.map((car, i) => ({ key: car.key, label: car.label, color: car.color, visibility: placements[i].visibility })));
    }
  });

  return <group name="cars">
    {drawn.map(car => <Car key={car.key} carKey={car.key} color={car.color} label={car.label} parts={parts} shadows={shadows} register={register}/>)}
  </group>;
}

type CarProps = { carKey: string; color: string; label: string; parts: StandInParts; shadows: boolean; register: (key: string, rig: CarRig | null) => void };

/** One car: builds its objects once per colour and label, and hands them to the shared frame loop. */
function Car({ carKey, color, label, parts, shadows, register }: CarProps) {
  const rig = useMemo(() => createRig(buildStandInCar(parts, color, shadows), label, color), [parts, color, label, shadows]);
  useEffect(() => () => rig.dispose(), [rig]);
  useLayoutEffect(() => {
    register(carKey, rig);
    return () => register(carKey, null);
  }, [register, carKey, rig]);
  return <primitive object={rig.root}/>;
}

/** A car body under a root the frame loop moves, with its driver and lap label above it. Hidden until first placed. */
function createRig(body: CarBody, text: string, color: string): CarRig {
  const root = new Group();
  root.name = `car ${text}`;
  // Yaw about the vertical, then pitch about the car's own lateral axis.
  root.rotation.order = 'YZX';
  root.visible = false;
  root.add(body.object);
  const { texture, aspect } = labelTexture(text, color);
  const material = new SpriteMaterial({ map: texture, sizeAttenuation: false, transparent: true, depthWrite: false, fog: false });
  const label = new Sprite(material);
  label.name = 'car-label';
  label.scale.set(LABEL_SCREEN_HEIGHT * aspect, LABEL_SCREEN_HEIGHT, 1);
  label.center.set(0.5, 0);
  label.position.set(0, LABEL_HEIGHT_M, 0);
  label.renderOrder = 11;
  root.add(label);
  return {
    root, body, label, time: Number.NaN, lastTime: Number.NaN, placement: emptyPlacement(), channels: emptyChannels(), wheelAngle: 0, overlapped: false, labelRow: 0,
    dispose() { body.dispose(); material.dispose(); texture.dispose(); },
  };
}
