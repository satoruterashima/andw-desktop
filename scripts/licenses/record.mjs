// Records what actually went into dist/: the modules rendered into each output file, and the hash of each output.
// The records are the input of scripts/third-party-licenses.mjs. They are written to dist/third-party/, which is
// not packaged (electron-builder.yml: files). Recording does not change the build output.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const RECORD_DIR = path.join('dist', 'third-party');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const slash = (p) => p.split('\\').join('/');

// Module id -> stable, machine-independent form: repo-relative path, or "virtual:<name>" for build helper code.
export function normalizeId(id, root = ROOT) {
  if (id.startsWith('\0')) return `virtual:${slash(id.slice(1)).split('?')[0]}`;
  const bare = id.split('?')[0];
  if (!path.isAbsolute(bare)) return bare.startsWith('node_modules/') || bare.startsWith('src/') ? slash(bare) : `virtual:${slash(bare)}`;
  return slash(path.relative(root, bare));
}

function writeRecord(name, record) {
  const dir = path.join(ROOT, RECORD_DIR);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), `${JSON.stringify(record, null, 1)}\n`);
}

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [slash(path.relative(base, p))];
  });
}

// Vite plugin for the renderer (both HTML entry points).
export function recordRendererModules() {
  const modules = new Set();
  // Script files whose modules were seen. A script outside this list (a worker, for one) was bundled separately.
  const code = new Set();
  let outDir = '';
  return {
    name: 'andw-record-modules',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') {
          code.add(`dist/renderer/${output.fileName}`);
          for (const [id, m] of Object.entries(output.modules)) if (m.renderedLength > 0) modules.add(normalizeId(id));
        } else {
          for (const from of output.originalFileNames ?? []) modules.add(normalizeId(path.resolve(ROOT, 'src/renderer', from)));
        }
      }
      // Style sheets are extracted from the chunks and report no rendered length: keep every one that was loaded.
      for (const id of this.getModuleIds()) if (/\.(css|scss|less)($|\?)/.test(id)) modules.add(normalizeId(id));
    },
    closeBundle() {
      // Everything on disk, so that files copied from public/ are covered as well.
      const outputs = Object.fromEntries(walk(outDir).sort().map((f) => [`dist/renderer/${f}`, sha256(readFileSync(path.join(outDir, f)))]));
      writeRecord('renderer.json', { modules: [...modules].sort(), code: [...code].sort(), outputs });
    },
  };
}

// esbuild results (metafile: true) for the main process and the preload script, and the tool that made them
// ({ tool, version }, taken from the module that ran). The helper code a tool adds is not listed in the metafile:
// the license check reads it from the output files and compares it with what was reviewed for this tool version.
export function recordElectronModules(results, builder) {
  const modules = new Set();
  const outputs = {};
  const builders = {};
  for (const result of results) {
    for (const [file, out] of Object.entries(result.metafile.outputs)) {
      outputs[slash(file)] = sha256(readFileSync(path.join(ROOT, file)));
      builders[slash(file)] = { tool: builder.tool, version: builder.version };
      for (const [id, input] of Object.entries(out.inputs)) if (input.bytesInOutput > 0) modules.add(slash(id));
    }
  }
  writeRecord('electron.json', { modules: [...modules].sort(), outputs, builders });
}
