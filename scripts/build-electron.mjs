// Bundles the Electron main process and the preload script.
// Preload runs with `sandbox: true`, so it must be a single CommonJS file that
// only requires `electron` (no other Node modules are available there).
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

// Single source of the version shown in the app (settings dialog): package.json "version".
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: false,
  logLevel: 'info',
  loader: { '.md': 'text' },
  define: { __ANDW_VERSION__: JSON.stringify(version) },
};

await build({
  ...common,
  entryPoints: ['src/main/main.ts'],
  outfile: 'dist/main/main.cjs',
});

await build({
  ...common,
  entryPoints: ['src/preload/preload.ts'],
  outfile: 'dist/preload/preload.cjs',
});
