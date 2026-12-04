// Prepares the third-party source archives that must be offered next to the installer (LGPL 2.1 §4: source "from the
// same place" as the object code) for the plug-ins compiled into it: StdUtils 1.14 and Nsis7z 19.00 (+ 7-Zip 19.00).
// Each archive is taken UNMODIFIED from its upstream URL (or from a local folder that already holds it) and accepted only
// if its SHA-256 equals the pinned value. Output (git-ignored): release/third-party-sources/ with the archives,
// SHA256SUMS.txt and README.txt. Nothing is uploaded.
// Usage: node scripts/prepare-installer-sources.mjs [--from <folder with the archives>]
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SOURCES = [
  {
    file: 'StdUtils.2018-10-27.zip',
    url: 'https://github.com/lordmulder/stdutils/releases/download/1.14/StdUtils.2018-10-27.zip',
    sha256: '3ffe893dc7477fdb1cac551a86ae017509e1f2d0ebdc7185fd0fbaf20870688c',
    what: 'StdUtils 1.14 for NSIS (LGPL 2.1+): binaries, LGPL.txt, LGPL_CLARIFICATION.txt and the complete sources (Contrib/StdUtils/StdUtils.2018-10-27.Sources.tar)',
  },
  {
    file: 'Nsis7z_19.00.7z',
    url: 'https://nsis.sourceforge.io/mediawiki/images/6/69/Nsis7z_19.00.7z',
    sha256: '6f2f3730049926f40442ee0c8b7d3e3dee7ace544d82467ff8059ea3f4201c58',
    what: 'Nsis7z 19.00 for NSIS: binaries and the plug-in\'s own sources (Contrib/nsis7z)',
  },
  {
    file: '7z1900-src.7z',
    url: 'https://www.7-zip.org/a/7z1900-src.7z',
    sha256: '9ba70a5e8485cf9061b30a2a84fe741de5aeb8dd271aab8889da0e9b3bf1868e',
    what: 'Official 7-Zip 19.00 source code (GNU LGPL; used by Nsis7z 19.00)',
  },
];

const fromIdx = process.argv.indexOf('--from');
const FROM = fromIdx > 0 ? path.resolve(process.argv[fromIdx + 1]) : null;
const OUT = path.resolve('release/third-party-sources');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

mkdirSync(OUT, { recursive: true });
const lines = [];
for (const s of SOURCES) {
  const target = path.join(OUT, s.file);
  let bytes;
  if (FROM && existsSync(path.join(FROM, s.file))) {
    bytes = readFileSync(path.join(FROM, s.file));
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
writeFileSync(
  path.join(OUT, 'README.txt'),
  [
    'Third-party source code for the plug-ins compiled into the ANDW Windows installer.',
    'All archives are unmodified copies of the upstream files below (SHA-256 in SHA256SUMS.txt).',
    'Notices and license texts: licenses/installer/ in the ANDW installation folder.',
    '',
    ...SOURCES.flatMap((s) => [`${s.file}`, `  ${s.what}`, `  Upstream: ${s.url}`, '']),
  ].join('\n'),
);
console.log(`wrote ${path.relative(process.cwd(), OUT)} (3 archives, SHA256SUMS.txt, README.txt)`);
