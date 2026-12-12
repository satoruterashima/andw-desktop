// Third-party license gate and generator. Run after "npm run build".
//   node scripts/third-party-licenses.mjs            check everything, then write dist/third-party/licenses-npm/
//   node scripts/third-party-licenses.mjs --update   rewrite the reviewed files third-party/THIRD-PARTY-*.txt from the
//                                                    manifest (review the diff), then check
//   node scripts/third-party-licenses.mjs --suggest  list what the build contains that the manifest does not
// Exit code 1 on any problem; nothing is written to licenses-npm/ in that case. Nothing is downloaded.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  NOTICES, OUTPUT_DIR, SOURCES_DOC, buildHelperCode, detectInlined, licenseReferences, listFiles, loadConfig, noticeLines, readBundle, renderOutputs, textHash, verify,
} from './licenses/lib.mjs';

const ROOT = process.cwd();
const args = process.argv.slice(2);
const unknownArgs = args.filter((a) => !['--update', '--suggest'].includes(a));
if (unknownArgs.length) {
  console.error(`unknown option: ${unknownArgs.join(' ')}`);
  process.exit(2);
}

if (args.includes('--suggest')) {
  const bundle = readBundle(ROOT);
  const { manifest, reviewed, licenseRefs } = loadConfig(ROOT);
  for (const [key, pkg] of bundle.packages) {
    if (manifest.packages.some((p) => `${p.name}@${p.version}` === key)) continue;
    const dir = [...pkg.dirs][0];
    const files = listFiles(path.join(ROOT, dir)).filter((f) => /^(licen[sc]e|copying|notice|third[-_ ]?party)[^/]*$/i.test(f));
    console.log(JSON.stringify({ name: pkg.name, version: pkg.version, texts: files.map((f) => ({ label: f, from: 'package', path: f, sha256: textHash(readFileSync(path.join(ROOT, dir, f))) })) }, null, 1));
  }
  for (const d of detectInlined(ROOT, bundle.packages)) {
    if (!manifest.inlines.some((i) => i.host === d.host && i.name === d.name) && !manifest.sourceAliases.some((a) => a.host === d.host && a.name === d.name)) console.log(`inlined: ${d.host} <- ${d.name} ${d.version ?? ''}`);
  }
  for (const [key, lines] of Object.entries(noticeLines(ROOT, bundle))) for (const l of lines) if (!reviewed[key]?.includes(l)) console.log(`unreviewed notice: ${key}: ${l}`);
  for (const [key, lines] of Object.entries(licenseReferences(ROOT, bundle))) for (const l of lines) if (!licenseRefs[key]?.some((r) => r.line === l)) console.log(`unreviewed license reference: ${key}: ${l}`);
  for (const [file, builder] of Object.entries(bundle.builders)) {
    const found = buildHelperCode(readFileSync(path.join(ROOT, file), 'utf8'));
    const reviewedCode = (manifest.buildHelpers ?? []).find((h) => h.tool === builder.tool && h.package === `${builder.tool}@${builder.version}`)?.outputs[file];
    if (reviewedCode?.sha256 !== found.sha256) console.log(`unreviewed build helper code: ${file} (${builder.tool}@${builder.version}) ${JSON.stringify({ helpers: found.names, sha256: found.sha256 })}`);
  }
  console.log('Review every item before adding it to third-party/ (docs/installer/THIRD_PARTY_MATERIALS.md).');
  process.exit(0);
}

if (args.includes('--update')) {
  const problems = [];
  const outputs = renderOutputs(ROOT, loadConfig(ROOT), problems);
  if (problems.length) {
    console.error(`FAIL: the reviewed files were not rewritten:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  for (const name of [NOTICES, SOURCES_DOC]) writeFileSync(path.join(ROOT, 'third-party', name), outputs.get(name));
  console.log('rewrote third-party/THIRD-PARTY-*.txt: review the diff before committing.');
}

const out = path.join(ROOT, OUTPUT_DIR);
rmSync(out, { recursive: true, force: true });
const { problems, outputs, summary } = verify(ROOT);
if (summary) console.log(JSON.stringify(summary));
if (problems.length) {
  console.error(`FAIL (${problems.length}):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
mkdirSync(out, { recursive: true });
for (const [name, content] of outputs) writeFileSync(path.join(out, name), content);
console.log(`OK: wrote ${outputs.size} files to ${OUTPUT_DIR}/`);
