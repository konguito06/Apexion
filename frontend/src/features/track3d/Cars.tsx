import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import { Group, Sprite, SpriteMaterial, type CanvasTexture } from 'three';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { buildModelCar, CAR_MODEL_URL, carTemplateFor, prepareCarTemplate, shouldLoadCarModel, type CarModelState, type CarTemplate } from './carModel';
import type { CarStatus } from './CarStatusList';
import { emptySample, sampleCentreline, type Centreline } from './geometry';
import { formatTime } from '../../time';
import { carFinished, carTime, type PlaybackTime } from './playback';
import {
  channelsAt, emptyChannels, emptyPlacement, headingFromTangent, labelRows, markOverlaps, pitchFromSlope, placeAtTime,
  type CarVisibility, type ChannelValues, type Placement,
} from './placement';
import { labelTexture } from './sceneObjects';
import { buildStandInCar, createStandInParts, disposeStandInParts, poseWheels, setCarOverlapped, type CarBody } from './standInCar';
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
  /** In time mode, past its own lap time: the car waits at the line and its label adds the lap time. */
  finished: boolean;
  setFinished(finished: boolean): void;
  dispose(): void;
};

type TracedCar = SceneCar & { trace: LapTrace };

/** Builds one car's body in its colour: the model once loaded, the stand-in otherwise. */
type BuildBody = (color: string, castShadow: boolean) => CarBody;

const NOT_REGISTERED: Placement = { visibility: 'no_data', distance: Number.NaN, nearestGap: Infinity };

export type CarsProps = {
  cars: SceneCar[];
  line: Centreline;
  /** Read every frame; each change asks for one frame. */
  playback: PlaybackTime;
  shadows: boolean;
  /** A phone-sized screen: the cars stay stand-ins and the model is never downloaded. */
  phone: boolean;
  /** Called when a car is added or removed, or is hidden or shown again; never on every frame. */
  onStatus: (statuses: CarStatus[]) => void;
};

/**
 * The cars, placed on the centreline from their own samples (design D9). One frame loop places every car first, then
 * turns its wheels (spin from the measured speed, decorative steering from the track's curvature, D10), marks cars
 * within 6 m of each other semi-transparent and stacks their labels. Nothing in the loop allocates, apart
 * from the status report when a car is hidden or shown again.
 *
 * Each car is the realistic model, painted in its colour, once the model has loaded; until then, if it fails to load
 * and on phones, it is the stand-in in the same colour (D10). The model loads in the background: nothing waits for it.
 */
export function Cars({ cars, line, playback, shadows, phone, onStatus }: CarsProps) {
  const invalidate = useThree(state => state.invalidate);
  const drawn = useMemo(() => cars.filter((car): car is TracedCar => car.trace !== null), [cars]);
  const parts = useMemo(() => createStandInParts(), []);
  useEffect(() => () => disposeStandInParts(parts), [parts]);
  const [model, setModel] = useState<CarModelState>({ status: 'loading' });
  const template = carTemplateFor(phone, model);
  const build = useMemo<BuildBody>(() => (template
    ? (color, castShadow) => buildModelCar(template, color, castShadow)
    : (color, castShadow) => buildStandInCar(parts, color, castShadow)), [template, parts]);
  const modelLoaded = useCallback((loaded: CarTemplate) => setModel({ status: 'ready', template: loaded }), []);
  const modelFailed = useCallback(() => setModel({ status: 'failed' }), []);

  const rigs = useRef(new Map<string, CarRig>());
  const register = useCallback((key: string, rig: CarRig | null) => {
    if (rig) rigs.current.set(key, rig); else rigs.current.delete(key);
    invalidate();
  }, [invalidate]);

  // Scratch space for the frame loop, plus the status last reported, so a report only goes out on a change.
  const frame = useRef({ sample: emptySample(), placements: [] as Placement[], overlaps: [] as boolean[], rows: [] as number[], reported: [] as CarVisibility[], reportedFinished: [] as boolean[], dirty: true });
  const report = useRef(onStatus);
  useLayoutEffect(() => { report.current = onStatus; }, [onStatus]);
  useEffect(() => { frame.current.dirty = true; invalidate(); }, [drawn, invalidate]);
  useEffect(() => playback.subscribe(invalidate), [playback, invalidate]);

  useFrame(() => {
    const scratch = frame.current;
    const { sample, placements, overlaps, rows, reported, reportedFinished } = scratch;
    placements.length = drawn.length;
    for (let i = 0; i < drawn.length; i += 1) {
      const rig = rigs.current.get(drawn[i].key);
      if (!rig) { placements[i] = NOT_REGISTERED; continue; }
      const { position, lap_time_s: lapTime } = drawn[i].trace;
      rig.time = carTime(playback.state, position, lapTime);
      const finished = carFinished(playback.state, lapTime);
      if (finished !== rig.finished) rig.setFinished(finished);
      placements[i] = placeAtTime(position, rig.time, rig.placement);
    }
    markOverlaps(placements, line.length, overlaps);
    labelRows(placements, line.length, rows);

    let changed = scratch.dirty || reported.length !== drawn.length;
    for (let i = 0; i < drawn.length; i += 1) {
      const rig = rigs.current.get(drawn[i].key);
      const visibility = placements[i].visibility;
      if (reported[i] !== visibility || reportedFinished[i] !== (rig?.finished ?? false)) changed = true;
      if (!rig) continue;
      const shown = visibility === 'shown';
      rig.root.visible = shown;
      if (shown) {
        sampleCentreline(line, placements[i].distance, sample);
        rig.root.position.set(sample.x, sample.z, -sample.y); // track frame → three.js, as toThree
        rig.root.rotation.set(0, headingFromTangent(sample.tx, sample.ty), pitchFromSlope(sample.slope));
        const speed = channelsAt(drawn[i].trace.car, rig.time, rig.channels).speed_kph;
        rig.wheelAngle = advanceWheelAngle(rig.wheelAngle, speed, rig.time - rig.lastTime, rig.body.wheelRadius);
        poseWheels(rig.body, rig.wheelAngle, steeringAngle(sample.curvature));
      }
      rig.lastTime = rig.time;
      if (overlaps[i] !== rig.overlapped) { rig.overlapped = overlaps[i]; setCarOverlapped(rig.body, rig.overlapped); }
      if (rows[i] !== rig.labelRow) { rig.labelRow = rows[i]; rig.label.center.set(0.5, -rows[i] * LABEL_ROW_STEP); }
    }
    if (changed) {
      scratch.dirty = false;
      reported.length = drawn.length;
      reportedFinished.length = drawn.length;
      for (let i = 0; i < drawn.length; i += 1) { reported[i] = placements[i].visibility; reportedFinished[i] = rigs.current.get(drawn[i].key)?.finished ?? false; }
      report.current(drawn.map((car, i) => ({
        key: car.key, label: car.label, color: car.color, visibility: placements[i].visibility,
        finishedLapS: reportedFinished[i] ? car.trace.lap_time_s : null,
      })));
    }
  });

  return <group name="cars">
    {drawn.map(car => <Car key={car.key} carKey={car.key} color={car.color} label={car.label} lapTimeS={car.trace.lap_time_s} build={build} shadows={shadows} register={register}/>)}
    {shouldLoadCarModel(phone) && <ErrorBoundary fallback={() => <CarModelFailed onFailed={modelFailed}/>}>
      <Suspense fallback={null}><CarModel onLoaded={modelLoaded}/></Suspense>
    </ErrorBoundary>}
  </group>;
}

/**
 * Loads the car model (once per page: drei caches it by URL) with the meshopt decoder and no Draco, checks it and
 * reports it. It suspends while loading and throws if the file can't be loaded or used; both leave the stand-ins.
 */
function CarModel({ onLoaded }: { onLoaded: (template: CarTemplate) => void }) {
  const { scene } = useGLTF(CAR_MODEL_URL, false, true);
  const template = useMemo(() => prepareCarTemplate(scene), [scene]);
  useEffect(() => { onLoaded(template); }, [template, onLoaded]);
  return null;
}

/** Shown by the error boundary when the model fails: reports it once (a boundary's fallback can't set state itself). */
function CarModelFailed({ onFailed }: { onFailed: () => void }) {
  useEffect(() => { onFailed(); }, [onFailed]);
  return null;
}

type CarProps = { carKey: string; color: string; label: string; lapTimeS: number | null; build: BuildBody; shadows: boolean; register: (key: string, rig: CarRig | null) => void };

/** One car: builds its objects once per body, colour and label, and hands them to the shared frame loop. */
function Car({ carKey, color, label, lapTimeS, build, shadows, register }: CarProps) {
  const rig = useMemo(() => createRig(build(color, shadows), label, color, lapTimeS), [build, color, label, lapTimeS, shadows]);
  useEffect(() => () => rig.dispose(), [rig]);
  useLayoutEffect(() => {
    register(carKey, rig);
    return () => register(carKey, null);
  }, [register, carKey, rig]);
  return <primitive object={rig.root}/>;
}

/**
 * A car body under a root the frame loop moves, with its driver and lap label above it. Hidden until first placed.
 * The label has a second texture with the lap time, shown once the car has finished (built up front: swapping a
 * texture is cheap, drawing one mid-playback is not).
 */
function createRig(body: CarBody, text: string, color: string, lapTimeS: number | null): CarRig {
  const root = new Group();
  root.name = `car ${text}`;
  // Yaw about the vertical, then pitch about the car's own lateral axis.
  root.rotation.order = 'YZX';
  root.visible = false;
  root.add(body.object);
  const running = labelTexture(text, color);
  const finished = lapTimeS === null ? null : labelTexture(`${text} · ${formatTime(lapTimeS)}`, color);
  const material = new SpriteMaterial({ map: running.texture, sizeAttenuation: false, transparent: true, depthWrite: false, fog: false });
  const label = new Sprite(material);
  label.name = 'car-label';
  const showLabel = ({ texture, aspect }: { texture: CanvasTexture; aspect: number }) => {
    material.map = texture;
    label.scale.set(LABEL_SCREEN_HEIGHT * aspect, LABEL_SCREEN_HEIGHT, 1);
  };
  showLabel(running);
  label.center.set(0.5, 0);
  label.position.set(0, LABEL_HEIGHT_M, 0);
  label.renderOrder = 11;
  root.add(label);
  const rig: CarRig = {
    root, body, label, time: Number.NaN, lastTime: Number.NaN, placement: emptyPlacement(), channels: emptyChannels(), wheelAngle: 0, overlapped: false, labelRow: 0,
    finished: false,
    setFinished(value) {
      rig.finished = value;
      showLabel(value && finished ? finished : running);
    },
    dispose() { body.dispose(); material.dispose(); running.texture.dispose(); finished?.texture.dispose(); },
  };
  return rig;
}
