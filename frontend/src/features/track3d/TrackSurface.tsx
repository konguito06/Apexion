import { useMemo } from 'react';
import type { Texture } from 'three';
import { buildRibbon, type Centreline } from './geometry';
import { ribbonGeometry, useDisposable } from './sceneObjects';

/** Metres per tarmac texture repeat, across and along the track. */
const TARMAC_TILE_M = 4;
/** Length of the painted start/finish line along the track, and its height above the tarmac to avoid z-fighting. */
const START_LINE_LENGTH_M = 1;
const MARKING_LIFT_M = 0.02;
/** Shown until the tarmac texture has loaded, or if it can't. */
const TARMAC_COLOUR = '#3b3d42';

export type TrackSurfaceProps = { line: Centreline; widthM: number; tarmac: Texture | null };

/** The tarmac ribbon at the nominal width, following elevation, and the white start/finish line across it at distance 0. */
export function TrackSurface({ line, widthM, tarmac }: TrackSurfaceProps) {
  const half = widthM / 2;
  const surface = useDisposable(useMemo(() => ribbonGeometry(buildRibbon(line, { left: half, right: -half, tileAcross: TARMAC_TILE_M, tileAlong: TARMAC_TILE_M })), [line, half]));
  const startLine = useDisposable(useMemo(() => ribbonGeometry(buildRibbon(line, {
    left: half, right: -half, leftLift: MARKING_LIFT_M, rightLift: MARKING_LIFT_M, start: -START_LINE_LENGTH_M / 2, end: START_LINE_LENGTH_M / 2,
  })), [line, half]));

  return <group name="track">
    <mesh geometry={surface} receiveShadow>
      {/* Keyed so the material recompiles with the map once the texture arrives. */}
      <meshStandardMaterial key={tarmac ? 'textured' : 'plain'} map={tarmac} color={tarmac ? '#ffffff' : TARMAC_COLOUR} roughness={0.92} metalness={0}/>
    </mesh>
    <mesh geometry={startLine} receiveShadow>
      <meshStandardMaterial color="#f2f2f2" roughness={0.6} polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1}/>
    </mesh>
  </group>;
}
