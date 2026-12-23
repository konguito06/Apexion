// three.js objects built from the pure geometry helpers, plus the hooks that create and dispose them.
// Imported only by the scene's components, so it stays in the lazily loaded 3D chunk.
import { useEffect, useState } from 'react';
import { useThree } from '@react-three/fiber';
import { BufferAttribute, BufferGeometry, CanvasTexture, LinearFilter, RepeatWrapping, SRGBColorSpace, TextureLoader, type Texture } from 'three';
import type { RibbonData } from './geometry';

/** A BufferGeometry from ribbon data (positions, normals, UVs and indices are all precomputed). */
export function ribbonGeometry(data: RibbonData): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(data.normals, 3));
  geometry.setAttribute('uv', new BufferAttribute(data.uvs, 2));
  geometry.setIndex(new BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/** Free a memoised GPU resource when it is replaced or the scene closes. */
export function useDisposable<T extends { dispose: () => void } | null>(resource: T): T {
  useEffect(() => () => resource?.dispose(), [resource]);
  return resource;
}

/** Served from frontend/public/textures (credits in CREDITS.md next to them). */
export const textureUrl = (name: string) => `${import.meta.env.BASE_URL}textures/${name}`;

/**
 * A tiling colour texture that loads in the background. Until it arrives, or if it fails, the caller draws a plain
 * colour: surface textures are decoration, so a missing file must not break the scene.
 */
export function useSurfaceTexture(url: string): Texture | null {
  const gl = useThree(state => state.gl);
  const invalidate = useThree(state => state.invalidate);
  const [texture, setTexture] = useState<Texture | null>(null);
  useEffect(() => {
    let active = true;
    let loaded: Texture | null = null;
    new TextureLoader().load(url, result => {
      if (!active) { result.dispose(); return; }
      result.wrapS = result.wrapT = RepeatWrapping;
      result.colorSpace = SRGBColorSpace;
      // The track is mostly seen at a grazing angle; anisotropic filtering keeps the tarmac from blurring.
      result.anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
      loaded = result;
      setTexture(result);
      invalidate();
    }, undefined, () => { /* keep the plain colour */ });
    return () => { active = false; loaded?.dispose(); };
  }, [url, gl, invalidate]);
  return texture;
}

/** A corner number drawn on a small canvas, for a sprite. Uses the page's own fonts, so nothing is downloaded. */
export function labelTexture(text: string): { texture: CanvasTexture; aspect: number } {
  const canvas = document.createElement('canvas');
  const height = 64;
  const width = Math.max(64, 28 + text.length * 30);
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = 'rgba(11, 13, 16, 0.78)';
    context.beginPath();
    // roundRect is missing from older browsers; a square box is fine there.
    if (typeof context.roundRect === 'function') context.roundRect(2, 2, width - 4, height - 4, 10); else context.rect(2, 2, width - 4, height - 4);
    context.fill();
    context.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    context.lineWidth = 2;
    context.stroke();
    context.fillStyle = '#ffffff';
    context.font = '700 40px "Titillium Web", "DM Sans", system-ui, sans-serif'; // the app's display font when it has loaded
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text, width / 2, height / 2 + 2);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  return { texture, aspect: width / height };
}

