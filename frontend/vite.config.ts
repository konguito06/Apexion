import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The 3D stack (three, react-three-fiber, drei and what drei pulls in) stays in its own chunk, loaded only by 3D Track.
// Checked before react-vendor so react-three-fiber's own scheduler copy stays out of the main bundle.
const threeStack = /\/node_modules\/(three|three-stdlib|three-mesh-bvh|@react-three|react-reconciler|its-fine|suspend-react|zustand|troika-[^/]+|bidi-js|webgl-sdf-generator|camera-controls|maath|meshline|@react-spring|@use-gesture|@monogrid|stats-gl|stats\.js|detect-gpu|hls\.js|tunnel-rat|@mediapipe)\//;

export default defineConfig({
  plugins: [react()],
  // The car model (public/models) is fetched by URL at runtime; this lets its test import the file to check it.
  assetsInclude: ['**/*.glb'],
  server: { proxy: { '/api': 'http://localhost:8000' } },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (threeStack.test(id)) return 'three';
          // Vite's lazy-import helper is shared by the main bundle and the 3D chunk; left alone, Rollup puts it
          // in 'three' and the Overview then downloads the whole 3D stack. react-vendor is always loaded anyway.
          if (id.includes('vite/preload-helper')) return 'react-vendor';
          if (id.includes('/node_modules/recharts/')) return 'charts';
          if (id.includes('/node_modules/react/') || id.includes('/node_modules/react-dom/') || id.includes('/node_modules/scheduler/')) return 'react-vendor';
        },
      },
    },
  },
  test: { environment: 'jsdom' },
});
