import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { recordRendererModules } from './scripts/licenses/record.mjs';

const dirname = path.dirname(fileURLToPath(import.meta.url));

// Renderer bundle. Served by the main process through the `andw-app://` protocol
// (see src/main/app-protocol.ts), so asset URLs must be relative.
//
// Two HTML entry points are built: the main app, and the Mermaid rendering
// sandbox (loaded only inside a sandboxed <iframe sandbox="allow-scripts">
// with no `allow-same-origin`, so it never shares DOM/storage with the main
// app even though both are served from the same andw-app:// origin).
export default defineConfig({
  root: 'src/renderer',
  base: './',
  // recordRendererModules() only writes dist/third-party/renderer.json (the input of the license check).
  plugins: [react(), recordRendererModules()],
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    target: 'chrome140',
    sourcemap: false,
    // Inline assets must not become data: URLs — CSP does not allow them.
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        main: path.resolve(dirname, 'src/renderer/index.html'),
        mermaidSandbox: path.resolve(dirname, 'src/renderer/mermaid-sandbox/index.html'),
      },
    },
  },
});
