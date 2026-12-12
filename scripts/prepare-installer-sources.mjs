// Prepares the third-party source archives that must be offered next to the installer:
//   - LGPL 2.1 §4 ("from the same place" as the object code) for the plug-ins compiled into the installer:
//     StdUtils 1.14 and Nsis7z 19.00 (+ 7-Zip 19.00);
//   - the Eclipse-licensed code compiled into lib/elk.bundled.js (elkjs, ELK, EMF, Xtext / Xtend).
// The list and the pinned SHA-256 values are in third-party/sources.json. Each archive is taken UNMODIFIED from the
// output folder (already prepared), from a local folder given with --from (may be repeated) or from its upstream URL,
// and is accepted only if its SHA-256 equals the pinned value. Output (git-ignored): release/third-party-sources/ with
// the archives, SHA256SUMS.txt and README.txt. Nothing is uploaded.
// Usage: node scripts/prepare-installer-sources.mjs [--from <folder with the archives>]...
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, renderSourcesDoc, SOURCES_DOC } from './licenses/lib.mjs';

const { sources } = loadConfig(process.cwd());
const SOURCES = [
  ...sources.installer,
  ...sources.components.flatMap((c) => c.archives.map((a) => ({ ...a, what: `${c.component} ${c.version} (${c.license})` }))),
];

const FROM = process.argv.flatMap((a, i) => (a === '--from' && process.argv[i + 1] ? [path.resolve(process.argv[i + 1])] : []));
const OUT = path.resolve('release/third-party-sources');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

mkdirSync(OUT, { recursive: true });
const lines = [];
for (const s of SOURCES) {
  const target = path.join(OUT, s.file);
  const local = [target, ...FROM.map((d) => path.join(d, s.file))].find((p) => existsSync(p) && sha(readFileSync(p)) === s.sha256);
  let bytes;
  if (local) {
    bytes = readFileSync(local);
  } else {
    const res = await fetch(s.url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`${s.file}: HTTP ${res.status} from ${s.url}`);
    bytes = Buffer.from(await res.arrayBuffer());
  }
  const got = sha(bytes);
  if (got !== s.sha256) throw new Error(`${s.file}: SHA-256 ${got} does not match the pinned ${s.sha256} — not used`);
  writeFileSync(target, bytes);
  lines.push(`${s.sha256}  ${s.file}`);
  console.log(`${s.file}: ${bytes.length} bytes, SHA-256 OK`);
}
writeFileSync(path.join(OUT, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`);
writeFileSync(path.join(OUT, SOURCES_DOC), renderSourcesDoc(sources));
writeFileSync(
  path.join(OUT, 'README.txt'),
  [
    'Third-party source code offered next to the ANDW Windows installer.',
    'All archives are unmodified copies of the upstream files below (SHA-256 in SHA256SUMS.txt).',
    'Notices and license texts: licenses/ in the ANDW installation folder.',
    `The components compiled into the application are described in ${SOURCES_DOC}.`,
    '',
    ...SOURCES.flatMap((s) => [`${s.file}`, `  ${s.what}`, `  Upstream: ${s.url}`, '']),
  ].join('\n'),
);
console.log(`wrote ${path.relative(process.cwd(), OUT)} (${SOURCES.length} archives, SHA256SUMS.txt, README.txt, ${SOURCES_DOC})`);
