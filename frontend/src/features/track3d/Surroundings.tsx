import { useEffect, useMemo, useRef, type ElementRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Sky } from '@react-three/drei';
import { PlaneGeometry, PMREMGenerator, Vector3, type DirectionalLight, type Texture } from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { buildRibbon, toThree, type Centreline, type CircuitExtent } from './geometry';
import { SHADOW_SPAN_M, VERGE_DROP_M, VERGE_OUTER_M, type SceneRanges } from './ranges';
import { ribbonGeometry, useDisposable } from './sceneObjects';

/** Metres per grass texture repeat. Larger than the photo's real scale, so the repeats are less obvious from above. */
const GRASS_TILE_M = 8;
/** Plain colours until the grass texture loads, or if it can't. */
const GRASS_COLOUR = '#4f6b2c';
/** Close to the sky's horizon, so fog and sky meet without a band. */
const HAZE_COLOUR = '#c9d4dc';
/** Towards the sun (three.js coordinates): high in the sky, from one side, the same on every circuit. */
const SUN_DIRECTION = new Vector3(-0.45, 0.8, 0.4).normalize();
const SUN_DISTANCE_M = 400;
const SHADOW_MAP_SIZE = 2048;

// Grass doesn't write depth and is drawn before everything else (sky, then ground, then verges), so the tarmac and
// kerbs always win where they meet it: no z-fighting at the track edge, nor where two parts of the circuit run close.
const ORDER_SKY = -30;
const ORDER_GROUND = -20;
const ORDER_VERGE = -10;

export type SurroundingsProps = { line: Centreline; extent: CircuitExtent; ranges: SceneRanges; widthM: number; grass: Texture | null; shadows: boolean };

/** Grass verges, ground, fog, procedural sky, reflections and the sun: everything around the track, none of it measured. */
export function Surroundings({ line, extent, ranges, widthM, grass, shadows }: SurroundingsProps) {
  return <>
    <color attach="background" args={[HAZE_COLOUR]}/>
    <fog attach="fog" args={[HAZE_COLOUR, ranges.fogNear, ranges.fogFar]}/>
    <SkyDome extent={extent} distance={ranges.skyDistance}/>
    <Reflections/>
    <hemisphereLight args={['#dbe6f2', '#45542c', 0.6]}/>
    <Sun shadows={shadows}/>
    <Ground extent={extent} ranges={ranges} grass={grass}/>
    <Verges line={line} widthM={widthM} grass={grass}/>
  </>;
}

function grassMaterial(grass: Texture | null) {
  // Keyed so the material recompiles with the map once the texture arrives.
  return <meshStandardMaterial key={grass ? 'textured' : 'plain'} attach="material" map={grass} color={grass ? '#ffffff' : GRASS_COLOUR} roughness={1} metalness={0} depthWrite={false}/>;
}

/** Ribbons of grass from the track edge out to 40 m on both sides, following elevation and sloping down at the outer edge. */
function Verges({ line, widthM, grass }: { line: Centreline; widthM: number; grass: Texture | null }) {
  const half = widthM / 2;
  const left = useDisposable(useMemo(() => ribbonGeometry(buildRibbon(line, { left: VERGE_OUTER_M, right: half, leftLift: -VERGE_DROP_M, tileAcross: GRASS_TILE_M, tileAlong: GRASS_TILE_M })), [line, half]));
  const right = useDisposable(useMemo(() => ribbonGeometry(buildRibbon(line, { left: -half, right: -VERGE_OUTER_M, rightLift: -VERGE_DROP_M, tileAcross: GRASS_TILE_M, tileAlong: GRASS_TILE_M })), [line, half]));
  return <group name="verges">
    <mesh geometry={left} renderOrder={ORDER_VERGE} receiveShadow>{grassMaterial(grass)}</mesh>
    <mesh geometry={right} renderOrder={ORDER_VERGE} receiveShadow>{grassMaterial(grass)}</mesh>
  </group>;
}

/** A large grass plane 1 m below the lowest point of the track; the fog hides its edge and its seam with the verges. */
function Ground({ extent, ranges, grass }: { extent: CircuitExtent; ranges: SceneRanges; grass: Texture | null }) {
  const geometry = useDisposable(useMemo(() => {
    const plane = new PlaneGeometry(ranges.groundSize, ranges.groundSize);
    plane.rotateX(-Math.PI / 2);
    // Tile the same texture as the verges, at the same scale.
    const uv = plane.getAttribute('uv');
    for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) * ranges.groundSize / GRASS_TILE_M, uv.getY(i) * ranges.groundSize / GRASS_TILE_M);
    return plane;
  }, [ranges.groundSize]));
  const [x, , z] = toThree(extent.centreX, extent.centreY, 0);
  return <mesh name="ground" geometry={geometry} position={[x, ranges.groundY, z]} renderOrder={ORDER_GROUND} receiveShadow>{grassMaterial(grass)}</mesh>;
}

/** drei's procedural sky (no download), centred on the circuit and drawn first. */
function SkyDome({ extent, distance }: { extent: CircuitExtent; distance: number }) {
  const sky = useRef<ElementRef<typeof Sky>>(null);
  const sunPosition = useMemo(() => SUN_DIRECTION.clone().multiplyScalar(distance), [distance]);
  // drei's Sky is a primitive, which react-three-fiber doesn't dispose.
  useEffect(() => {
    const object = sky.current;
    return () => { object?.geometry.dispose(); (object?.material as { dispose?: () => void } | undefined)?.dispose?.(); };
  }, []);
  const [x, , z] = toThree(extent.centreX, extent.centreY, 0);
  return <group position={[x, 0, z]} renderOrder={ORDER_SKY}>
    <Sky ref={sky} distance={distance} sunPosition={sunPosition} turbidity={6} rayleigh={1.2} mieCoefficient={0.004} mieDirectionalG={0.8}/>
  </group>;
}

/** Image-based reflections from three's RoomEnvironment, prefiltered once with PMREM. Nothing is downloaded. */
function Reflections() {
  const get = useThree(state => state.get);
  useEffect(() => {
    const { gl, scene, invalidate } = get();
    const pmrem = new PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const target = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    scene.environment = target.texture;
    // A soft fill: the sun and sky light do most of the work; this gives paint and kerbs some sheen.
    scene.environmentIntensity = 0.35;
    invalidate();
    return () => { scene.environment = null; target.dispose(); };
  }, [get]);
  return null;
}

/**
 * The sun: one directional light whose shadow camera (a square of SHADOW_SPAN_M) follows the orbit target, so shadows
 * stay sharp on a 6 km circuit. Moved in the render loop, which runs only when a frame is drawn; nothing is allocated.
 */
function Sun({ shadows }: { shadows: boolean }) {
  const light = useRef<DirectionalLight>(null);
  useFrame(state => {
    const sun = light.current;
    const target = (state.controls as unknown as { target?: Vector3 } | null)?.target;
    if (!sun || !target) return;
    sun.target.position.copy(target);
    sun.target.updateMatrixWorld();
    sun.position.copy(target).addScaledVector(SUN_DIRECTION, SUN_DISTANCE_M);
  });
  const half = SHADOW_SPAN_M / 2;
  return <directionalLight ref={light} intensity={2.4} color="#fff4e5" castShadow={shadows}
    shadow-mapSize={[SHADOW_MAP_SIZE, SHADOW_MAP_SIZE]} shadow-bias={-0.0004} shadow-normalBias={0.04}
    shadow-camera-left={-half} shadow-camera-right={half} shadow-camera-top={half} shadow-camera-bottom={-half}
    shadow-camera-near={1} shadow-camera-far={SUN_DISTANCE_M * 2}/>;
}
