import { useMemo } from 'react';
import { DataTexture, LinearMipmapLinearFilter, NearestFilter, RepeatWrapping, SRGBColorSpace } from 'three';
import { buildRibbon, mergeRibbons, type Centreline } from './geometry';
import { KERB_WIDTH_M, kerbOffsets, kerbRange, kerbSpans } from './kerbs';
import { ribbonGeometry, useDisposable } from './sceneObjects';
import type { Corner } from './types';

/** Length of each red or white block along the kerb. */
const STRIPE_M = 1;
/** Just above the grass, level with the tarmac edge. */
const KERB_LIFT_M = 0.03;

/** Two texels, red then white, repeated along the kerb. Generated, so nothing is downloaded. */
function stripeTexture() {
  const texture = new DataTexture(new Uint8Array([215, 25, 32, 255, 244, 244, 244, 255]), 1, 2);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = NearestFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export type KerbsProps = { line: Centreline; corners: Corner[]; widthM: number };

/**
 * Decorative red-and-white kerbs on the inside of each corner, 30 m either side of it, all in one mesh.
 * Placed from corner positions, not measured: the sources have no kerbs.
 */
export function Kerbs({ line, corners, widthM }: KerbsProps) {
  const geometry = useDisposable(useMemo(() => ribbonGeometry(mergeRibbons(kerbSpans(corners, line.length).map(kerb => {
    const [start, end] = kerbRange(kerb, line.length);
    return buildRibbon(line, { ...kerbOffsets(kerb.side, widthM), leftLift: KERB_LIFT_M, rightLift: KERB_LIFT_M, start, end, tileAcross: KERB_WIDTH_M, tileAlong: 2 * STRIPE_M });
  }))), [line, corners, widthM]));
  const stripes = useDisposable(useMemo(() => stripeTexture(), []));
  return <mesh name="kerbs" geometry={geometry} receiveShadow>
    <meshStandardMaterial map={stripes} roughness={0.55} metalness={0}/>
  </mesh>;
}
