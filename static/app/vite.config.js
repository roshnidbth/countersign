import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// Forge serves Custom UI from a sub-path, so assets must use relative URLs.
// `vite --mode mock` swaps @forge/bridge for a local mock to preview the UI without Jira.
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react()],
  resolve:
    mode === 'mock'
      ? { alias: { '@forge/bridge': fileURLToPath(new URL('./src/dev/bridge-mock.js', import.meta.url)) } }
      : {},
  server: { port: 5178, strictPort: true, fs: { allow: ['../..'] } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
}));
