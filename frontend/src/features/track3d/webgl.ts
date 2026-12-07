export const WEBGL_UNAVAILABLE = 'Your browser could not start WebGL, which the 3D view needs. Turn on hardware acceleration or try another browser. The lap list still works, and the rest of Apexion is unaffected.';

let cached: boolean | undefined;

/** Whether the browser can create a WebGL context. Checked once, before the 3D chunk is downloaded. */
export function webglAvailable(): boolean {
  if (cached !== undefined) return cached;
  try {
    // Browsers without WebGL (and jsdom) don't define the context constructors; skip the canvas probe then.
    const canvas = typeof window !== 'undefined' && (window.WebGL2RenderingContext || window.WebGLRenderingContext) ? document.createElement('canvas') : null;
    const context = canvas && (canvas.getContext('webgl2') || canvas.getContext('webgl'));
    cached = Boolean(context);
    // Release the probe's context; browsers allow only a few at once.
    context?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    cached = false;
  }
  return cached;
}
