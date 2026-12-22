// Checks the output of `npm run dist:win` (read-only; nothing is uploaded or installed):
//   - the installer exists; prints its size and SHA-256 and writes `<installer>.sha256` (sha256sum format)
//   - app.asar contains ONLY package.json, dist/main/main.cjs, dist/preload/preload.cjs and dist/renderer/**,
//     and every dist/renderer file is byte-identical to the local build
//   - nothing unexpected is packaged (node_modules, source maps, tests, docs, evidence, env files, keys)
//   - license files are shipped (ANDW, third-party, Electron, Chromium, bundled fonts)
//   - the third-party license gate passes for this build, licenses/npm/ and licenses/installer/ are the reviewed files,
//     and the source archives offered next to the installer are prepared (scripts/licenses/lib.mjs)
//   - packaged package.json: version and main
//   - Electron fuses of the packaged ANDW.exe
// Writes release/check-report.json and exits 1 on any failure.
// Usage: node scripts/check-installer.mjs   (after npm run dist:win)
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { verifyFfmpeg } from './ffmpeg/lib.mjs';
import { loadConfig, verify, verifyArchives, verifyShipped } from './licenses/lib.mjs';

const require = createRequire(import.meta.url);
// Both come with electron-builder (app-builder-lib dependencies); used read-only here.
const asar = require('@electron/asar');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');

const ROOT = process.cwd();
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const RELEASE = path.join(ROOT, 'release');
const INSTALLER = path.join(RELEASE, `ANDW-Setup-${pkg.version}-x64.exe`);
const UNPACKED = path.join(RELEASE, 'win-unpacked');
const ASAR = path.join(UNPACKED, 'resources', 'app.asar');
const EXE = path.join(UNPACKED, 'ANDW.exe');

const problems = [];
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
function walk(dir, base = dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, base));
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

for (const p of [INSTALLER, ASAR, EXE]) if (!existsSync(p)) problems.push(`missing: ${rel(p)}`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

// 1. Installer size and SHA-256
const installerBytes = readFileSync(INSTALLER);
const installer = { path: rel(INSTALLER), bytes: installerBytes.length, sha256: sha256(installerBytes) };
writeFileSync(`${INSTALLER}.sha256`, `${installer.sha256}  ${path.basename(INSTALLER)}\n`);

// 2. app.asar contents
// @electron/asar splits archive paths on the platform separator: names are reported with '/', converted for lookups.
const native = (p) => p.split('/').join(path.sep);
const extract = (p) => asar.extractFile(ASAR, native(p));
const listed = asar.listPackage(ASAR, { isPack: false }).map((p) => p.replace(/\\/g, '/').replace(/^\//, ''));
const asarFiles = listed.filter((p) => {
  try { return !asar.statFile(ASAR, native(p), false).files; } catch { return false; }
});
if (asarFiles.length === 0) problems.push('app.asar: no files could be listed');
const allowed = (p) => p === 'package.json' || p === 'dist/main/main.cjs' || p === 'dist/preload/preload.cjs' || p.startsWith('dist/renderer/');
for (const f of asarFiles) if (!allowed(f)) problems.push(`unexpected file in app.asar: ${f}`);
const forbidden = /(^|\/)(node_modules|tests?|docs|evidence|\.git|test-results|playwright-report|coverage)(\/|$)|\.map$|(^|\/)\.env|\.(pem|key|pfx|p12)$/i;
for (const f of asarFiles) if (forbidden.test(f)) problems.push(`forbidden path in app.asar: ${f}`);
for (const f of ['package.json', 'dist/main/main.cjs', 'dist/preload/preload.cjs', 'dist/renderer/index.html']) if (!asarFiles.includes(f)) problems.push(`missing in app.asar: ${f}`);

// every local dist/ bundle file must be in app.asar, byte-identical
const localDist = [
  'dist/main/main.cjs',
  'dist/preload/preload.cjs',
  ...walk(path.join(ROOT, 'dist/renderer')).map((f) => `dist/renderer/${f}`),
].filter((f) => !f.endsWith('.map'));
let identical = 0;
for (const f of localDist) {
  if (!asarFiles.includes(f)) { problems.push(`local build file not packaged: ${f}`); continue; }
  const packed = extract(f);
  if (sha256(packed) !== sha256(readFileSync(path.join(ROOT, f)))) problems.push(`packaged file differs from local build: ${f}`);
  else identical++;
}
for (const f of asarFiles.filter((x) => x.startsWith('dist/'))) if (!localDist.includes(f)) problems.push(`packaged file not in the local build: ${f}`);

// packaged package.json
const packedPkg = JSON.parse(extract('package.json').toString('utf8'));
if (packedPkg.version !== pkg.version) problems.push(`packaged version ${packedPkg.version} != ${pkg.version}`);
if (packedPkg.main !== 'dist/main/main.cjs') problems.push(`packaged main is ${packedPkg.main}`);

// 3. Licenses and bundled assets
problems.push(...verifyFfmpeg(ROOT, UNPACKED));
const unpackedRoot = readdirSync(UNPACKED);
for (const f of ['LICENSE.ANDW.txt', 'THIRD_PARTY_LICENSES.md', 'FFMPEG-NOTICE.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html']) {
  if (!unpackedRoot.includes(f)) problems.push(`missing next to ANDW.exe: ${f}`);
}
if (existsSync(path.join(UNPACKED, 'LICENSE.ANDW.txt')) && !readFileSync(path.join(UNPACKED, 'LICENSE.ANDW.txt'), 'utf8').includes('Copyright (c) 2026 SATO Works')) {
  problems.push('LICENSE.ANDW.txt does not carry the ANDW copyright line');
}
// installer notices (licenses/installer/): every file of build/installer-licenses shipped byte-identical, nothing else
const LIC_SRC = path.join(ROOT, 'build', 'installer-licenses');
const LIC_DST = path.join(UNPACKED, 'licenses', 'installer');
const licSrc = existsSync(LIC_SRC) ? walk(LIC_SRC).sort() : [];
const licDst = existsSync(LIC_DST) ? walk(LIC_DST).sort() : [];
if (licSrc.length === 0) problems.push('build/installer-licenses is missing or empty');
if (JSON.stringify(licSrc) !== JSON.stringify(licDst)) problems.push(`licenses/installer differs from build/installer-licenses: ${JSON.stringify(licDst)}`);
for (const f of licSrc) {
  if (existsSync(path.join(LIC_DST, f)) && sha256(readFileSync(path.join(LIC_SRC, f))) !== sha256(readFileSync(path.join(LIC_DST, f)))) problems.push(`licenses/installer/${f} is not byte-identical to build/installer-licenses/${f}`);
}
for (const f of ['INSTALLER-THIRD-PARTY-NOTICES.txt', 'LGPL-2.1.txt', 'StdUtils-LGPL_CLARIFICATION.txt', 'StdUtils-blake2-COPYING.txt', 'StdUtils-rhash-COPYING.txt', '7-Zip-19.00-License.txt', 'NSIS-COPYING.txt']) {
  if (!licDst.includes(f)) problems.push(`missing licenses/installer/${f}`);
}
for (const f of ['dist/renderer/licenses/FONT-NOTICES.txt', 'dist/renderer/licenses/OFL-BIZUDPGothic.txt', 'dist/renderer/licenses/OFL-JetBrainsMono.txt']) {
  if (!asarFiles.includes(f)) problems.push(`missing in app.asar: ${f}`);
}
const fonts = asarFiles.filter((f) => /\.(woff2?|ttf)$/i.test(f));
if (!fonts.some((f) => /BIZUDPGothic/i.test(f)) || !fonts.some((f) => /JetBrainsMono/i.test(f))) problems.push(`bundled fonts not found in app.asar: ${JSON.stringify(fonts)}`);
const sandbox = asarFiles.filter((f) => f.startsWith('dist/renderer/mermaid-sandbox/'));
if (!sandbox.some((f) => f.endsWith('.html'))) problems.push('Mermaid sandbox page not found in app.asar');

// third-party license gate: the build against the manifest, the installed files, the source archives
problems.push(...verify(ROOT).problems);
problems.push(...verifyShipped(ROOT, UNPACKED));
problems.push(...verifyArchives(ROOT, loadConfig(ROOT).sources));

// 4. Fuses
const wire = await getCurrentFuseWire(EXE);
const fuseName = (k) => FuseV1Options[k];
const fuses = Object.fromEntries(Object.entries(wire).filter(([k]) => /^\d+$/.test(k)).map(([k, v]) => [fuseName(Number(k)) ?? k, v === '1'.charCodeAt(0) ? 'enabled' : v === '0'.charCodeAt(0) ? 'disabled' : `other(${v})`]));
const expectFuse = { RunAsNode: 'disabled', EnableNodeOptionsEnvironmentVariable: 'disabled', EnableNodeCliInspectArguments: 'disabled', OnlyLoadAppFromAsar: 'enabled' };
for (const [k, v] of Object.entries(expectFuse)) if (fuses[k] !== v) problems.push(`fuse ${k} is ${fuses[k]}, expected ${v}`);

// 5. Other files in release/ (nothing uploaded; blockmaps / update metadata are not expected with publish: null)
const releaseRoot = readdirSync(RELEASE).filter((f) => statSync(path.join(RELEASE, f)).isFile());

const report = {
  checkedAt: new Date().toISOString(),
  version: pkg.version,
  installer,
  appAsar: { files: asarFiles.length, identicalToLocalBuild: identical, bytes: statSync(ASAR).size, sha256: sha256(readFileSync(ASAR)) },
  unpackedRoot,
  npmLicenses: ['THIRD-PARTY-NOTICES.txt', 'THIRD-PARTY-SOURCES-elkjs.txt', 'EPL-1.0.html', 'SHA256SUMS.txt']
    .filter((f) => existsSync(path.join(UNPACKED, 'licenses', 'npm', f)))
    .map((f) => ({ file: `licenses/npm/${f}`, sha256: sha256(readFileSync(path.join(UNPACKED, 'licenses', 'npm', f))) })),
  installerLicenses: licDst.map((f) => ({ file: `licenses/installer/${f}`, sha256: sha256(readFileSync(path.join(LIC_DST, f))) })),
  fonts,
  fuses,
  releaseFiles: releaseRoot,
  problems,
};
writeFileSync(path.join(RELEASE, 'check-report.json'), JSON.stringify(report, null, 1));
console.log(`installer ${installer.path}\n  ${installer.bytes} bytes\n  sha256 ${installer.sha256}`);
console.log(`app.asar: ${asarFiles.length} files, ${identical} identical to the local build`);
console.log(`fuses: ${JSON.stringify(fuses)}`);
console.log(`release/: ${releaseRoot.join(', ')}`);
if (problems.length) {
  console.error(`FAIL (${problems.length}):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('OK');
