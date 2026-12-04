// Makes a TEST-ONLY copy of release/win-unpacked for tests/e2e/packaged-smoke.spec.ts.
// The shipped ANDW.exe has the nodeCliInspect fuse disabled (electron-builder.yml electronFuses), which Playwright needs to
// drive the main process. The copy differs from the shipped build by exactly that one fuse; every other file
// (resources/app.asar included) is verified byte-identical. The copy is never distributed.
// Usage: node scripts/packaged-smoke-copy.mjs <destination folder outside the repository>
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options } = require('@electron/fuses');

const SRC = path.resolve('release/win-unpacked');
const DEST = path.resolve(process.argv[2] ?? '');
if (!process.argv[2] || existsSync(DEST)) {
  console.error('usage: node scripts/packaged-smoke-copy.mjs <new destination folder> (must not exist)');
  process.exit(2);
}
if (!path.relative(process.cwd(), DEST).startsWith('..')) {
  console.error('the destination must be outside the repository');
  process.exit(2);
}
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const files = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]));

cpSync(SRC, DEST, { recursive: true });
const exe = path.join(DEST, 'ANDW.exe');
await flipFuses(exe, { version: FuseVersion.V1, [FuseV1Options.EnableNodeCliInspectArguments]: true });

const differing = files(SRC).filter((f) => sha(path.join(SRC, f)) !== sha(path.join(DEST, f)));
const before = await getCurrentFuseWire(path.join(SRC, 'ANDW.exe'));
const after = await getCurrentFuseWire(exe);
const changedFuses = Object.keys(before).filter((k) => /^\d+$/.test(k) && before[k] !== after[k]).map((k) => FuseV1Options[Number(k)] ?? k);
const a = readFileSync(path.join(SRC, 'ANDW.exe')); const b = readFileSync(exe);
let bytes = 0; for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) bytes++;
console.log(JSON.stringify({ dest: DEST, files: files(SRC).length, differingFiles: differing, changedFuses, exeBytesChanged: bytes, appAsarSha256: sha(path.join(DEST, 'resources', 'app.asar')) }, null, 1));
if (differing.length !== 1 || differing[0] !== 'ANDW.exe' || changedFuses.join() !== 'EnableNodeCliInspectArguments') process.exit(1);
