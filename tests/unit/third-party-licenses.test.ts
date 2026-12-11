// The third-party license gate (scripts/licenses/lib.mjs): it must pass for correct materials and fail for every kind
// of damage. Faults are injected into a small made-up project in a temporary folder, or into an in-memory copy of the
// real configuration; the repository files are never modified.
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NOTICES, SOURCES_DOC, loadConfig, readInside, renderOutputs, sha256, textHash, verify, verifyArchives, verifyShipped, verifyStatic,
} from '../../scripts/licenses/lib.mjs';

let root: string;
const at = (rel: string) => path.join(root, rel);
const put = (rel: string, data: string) => { mkdirSync(path.dirname(at(rel)), { recursive: true }); writeFileSync(at(rel), data); };
const read = (rel: string) => readFileSync(at(rel), 'utf8');
const json = (rel: string, data: unknown) => put(rel, `${JSON.stringify(data, null, 1)}\n`);
const edit = (rel: string, change: (data: any) => void) => { const data = JSON.parse(read(rel)); change(data); json(rel, data); };
const hash = (rel: string) => textHash(readFileSync(at(rel)));

const MIT = (who: string) => `MIT License\n\nCopyright (c) 2020 ${who}\n\nPermission is hereby granted, free of charge.\n`;
const entry = (name: string, version: string, files: string[], extra: Record<string, unknown> = {}) => ({
  name, version, license: 'MIT', origin: 'direct', lines: [],
  texts: files.map((f) => ({ label: f, from: 'package', path: f, sha256: hash(`node_modules/${name}/${f}`) })),
  copyright: [`Copyright (c) 2020 ${name} authors`], ...extra,
});
const pin = (rel: string) => ({ path: rel, sha256: sha256(readFileSync(at(rel))) });

function buildRecords() {
  const out = (files: string[]) => Object.fromEntries(files.map((f) => [f, sha256(readFileSync(at(f)))]));
  json('dist/third-party/renderer.json', { modules: ['node_modules/alpha/index.js', 'node_modules/elkjs/lib/elk.bundled.js', 'src/main.ts'], code: [], outputs: out(['dist/renderer/index.html']) });
  json('dist/third-party/electron.json', { modules: ['src/main.ts'], outputs: out(['dist/main/main.cjs', 'dist/preload/preload.cjs']) });
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'andw-lic-'));
  json('package-lock.json', { packages: { 'node_modules/alpha': {}, 'node_modules/elkjs': {} } });
  put('LICENSE', MIT('ANDW'));
  put('THIRD_PARTY_LICENSES.md', '# list\n');
  json('node_modules/alpha/package.json', { name: 'alpha', version: '1.0.0' });
  put('node_modules/alpha/LICENSE', MIT('alpha authors'));
  put('node_modules/alpha/NOTICE', 'alpha NOTICE\n');
  put('node_modules/alpha/index.js', 'export const a = 1;\n//# sourceMappingURL=index.js.map\n');
  json('node_modules/alpha/index.js.map', { version: 3, sources: ['../.pnpm/beta@2.0.0/node_modules/beta/x.js'], sourcesContent: ['export const b = 2;'], mappings: '' });
  json('node_modules/elkjs/package.json', { name: 'elkjs', version: '0.12.1' });
  put('node_modules/elkjs/LICENSE', MIT('elkjs authors'));
  put('node_modules/elkjs/lib/elk.bundled.js', 'var elk;\n');
  put('src/main.ts', 'export {};\n');
  put('src/renderer/public/licenses/OFL.txt', 'SIL Open Font License\n');
  put('build/installer-licenses/NSIS.txt', 'installer notice\n');
  put('third-party/licenses/beta/LICENSE', MIT('beta authors'));
  put('third-party/licenses/EPL.html', '<p>EPL</p>\n');
  put('third-party/licenses/components/elk.txt', 'ELK notice\n');
  put('dist/main/main.cjs', 'main\n');
  put('dist/preload/preload.cjs', 'preload\n');
  put('dist/renderer/index.html', '<html></html>\n');
  json('third-party/reviewed-notice-lines.json', {});
  json('third-party/reviewed-license-refs.json', {});
  json('third-party/sources.json', {
    host: 'elkjs@0.12.1',
    document: { header: ['Sources'], footer: [] },
    components: [{ component: 'ELK', version: '0.12.1', license: 'EPL-2.0', sourceRequired: true, archives: [{ file: 'elk.tar.gz', url: 'https://example.invalid/elk.tar.gz', sha256: sha256('elk source') }] }],
    installer: [],
  });
  json('third-party/manifest.json', {
    schema: 1,
    header: ['Third-party notices'],
    virtualModules: [],
    sourceAliases: [],
    inlines: [{ host: 'alpha@1.0.0', name: 'beta', version: '2.0.0', detect: 'sourcemap' }],
    pinnedFiles: [{ package: 'elkjs@0.12.1', path: 'lib/elk.bundled.js', sha256: sha256(readFileSync(at('node_modules/elkjs/lib/elk.bundled.js'))) }],
    assets: [{ path: 'src/renderer/public/licenses/OFL.txt', sha256: hash('src/renderer/public/licenses/OFL.txt'), text: true }],
    installerLicenses: [pin('build/installer-licenses/NSIS.txt')],
    extraFiles: [{ ...pin('third-party/licenses/EPL.html'), ship: 'EPL-1.0.html' }],
    components: [{ id: 'elk', requires: 'elkjs@0.12.1', from: 'vendored', path: 'third-party/licenses/components/elk.txt', sha256: hash('third-party/licenses/components/elk.txt') }],
    packages: [
      entry('alpha', '1.0.0', ['LICENSE', 'NOTICE']),
      entry('elkjs', '0.12.1', ['LICENSE']),
      { name: 'beta', version: '2.0.0', license: 'MIT', origin: 'inlined', lines: [], copyright: ['Copyright (c) 2020 beta authors'],
        texts: [{ label: 'LICENSE', from: 'vendored', path: 'third-party/licenses/beta/LICENSE', sha256: hash('third-party/licenses/beta/LICENSE') }] },
    ],
  });
  const outputs = renderOutputs(root, loadConfig(root), []);
  for (const name of [NOTICES, SOURCES_DOC]) put(`third-party/${name}`, outputs.get(name)!.toString('utf8'));
  buildRecords();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const problems = () => verify(root).problems.join('\n');

describe('third-party license gate (made-up project)', () => {
  it('passes for correct materials and produces the same bytes every time', () => {
    expect(verify(root).problems).toEqual([]);
    const first = verify(root).outputs;
    const second = verify(root).outputs;
    expect([...first.keys()].sort()).toEqual(['EPL-1.0.html', 'SHA256SUMS.txt', NOTICES, SOURCES_DOC].sort());
    for (const [name, content] of first) expect(second.get(name)!.equals(content)).toBe(true);
    expect(first.get(NOTICES)!.toString()).toContain('Copyright (c) 2020 beta authors');
    expect(first.get(NOTICES)!.toString()).toContain('alpha NOTICE');
  });

  it('fails when a license text is deleted', () => {
    unlinkSync(at('node_modules/alpha/LICENSE'));
    expect(problems()).toContain('missing file: node_modules/alpha/LICENSE');
    unlinkSync(at('third-party/licenses/beta/LICENSE'));
    expect(problems()).toContain('missing file: third-party/licenses/beta/LICENSE');
  });

  it('fails when a copyright line is removed from a text, even if its hash is updated', () => {
    put('third-party/licenses/beta/LICENSE', MIT('beta authors').replace('Copyright (c) 2020 beta authors\n', ''));
    edit('third-party/manifest.json', (m) => { m.packages[2].texts[0].sha256 = hash('third-party/licenses/beta/LICENSE'); });
    expect(problems()).toContain('beta@2.0.0: copyright line is not in the shipped text');
  });

  it('fails when an entry records neither a copyright line nor a reason', () => {
    edit('third-party/manifest.json', (m) => { m.packages[0].copyright = []; });
    expect(problems()).toContain('alpha@1.0.0: no copyright line recorded');
  });

  it('fails when a package version changes', () => {
    json('node_modules/alpha/package.json', { name: 'alpha', version: '1.0.1' });
    const found = problems();
    expect(found).toContain('unregistered third-party code in the build: alpha@1.0.1');
    expect(found).toContain('was reviewed for alpha@1.0.0');
  });

  it('fails when a license file no longer has the reviewed hash', () => {
    appendFileSync(at('node_modules/alpha/LICENSE'), 'extra clause\n');
    expect(problems()).toContain('alpha@1.0.0: SHA-256 of LICENSE does not match');
  });

  it('fails when a NOTICE file is not shipped', () => {
    edit('third-party/manifest.json', (m) => { m.packages[0].texts.pop(); });
    expect(problems()).toContain('alpha@1.0.0: license/notice file is not shipped: NOTICE');
  });

  it('fails for unregistered code, inlined code and build helper code', () => {
    json('node_modules/gamma/package.json', { name: 'gamma', version: '3.0.0' });
    put('node_modules/gamma/index.js', 'export default 1;\n');
    json('node_modules/alpha/index.js.map', { version: 3, sources: ['../beta/x.js', '../delta/y.js'], mappings: '' });
    edit('dist/third-party/renderer.json', (r) => { r.modules.push('node_modules/gamma/index.js', 'virtual:unknown/helper.js', '../outside.js'); });
    const found = problems();
    expect(found).toContain('unregistered third-party code in the build: gamma@3.0.0');
    expect(found).toContain('unregistered code inlined into alpha@1.0.0: delta');
    expect(found).toContain('unknown build helper code: virtual:unknown/helper.js');
    expect(found).toContain('unknown origin: ../outside.js');
  });

  it('fails when the inlined version differs from the reviewed one', () => {
    json('node_modules/alpha/index.js.map', { version: 3, sources: ['../.pnpm/beta@2.1.0/node_modules/beta/x.js'], mappings: '' });
    expect(problems()).toContain('inlined version mismatch in alpha@1.0.0: beta is 2.1.0');
  });

  it('fails when bundled code carries a copyright notice that was not reviewed', () => {
    put('node_modules/alpha/index.js', '/*! Copyright (c) 2024 Someone Else */\nexport const a = 1;\n//# sourceMappingURL=index.js.map\n');
    expect(problems()).toContain('unreviewed copyright/license notice in alpha@1.0.0: Copyright (c) 2024 Someone Else');
  });

  it('fails when the elkjs code or its version no longer matches the source materials', () => {
    appendFileSync(at('node_modules/elkjs/lib/elk.bundled.js'), '// rebuilt\n');
    expect(problems()).toContain('SHA-256 of node_modules/elkjs/lib/elk.bundled.js');
    json('node_modules/elkjs/package.json', { name: 'elkjs', version: '0.13.0' });
    edit('third-party/manifest.json', (m) => { m.packages[1].version = '0.13.0'; });
    expect(problems()).toContain('sources.json is for elkjs@0.12.1, which is not in the manifest');
  });

  it('fails when a required source archive is missing, wrong or not recorded', () => {
    const sources = loadConfig(root).sources;
    expect(verifyArchives(root, sources).join()).toContain('source archive is not prepared');
    put('release/third-party-sources/elk.tar.gz', 'other bytes');
    expect(verifyArchives(root, sources).join()).toContain('source archive has the wrong SHA-256: elk.tar.gz');
    put('release/third-party-sources/elk.tar.gz', 'elk source');
    expect(verifyArchives(root, sources)).toEqual([]);
    expect(verify(root, { requireArchives: true }).problems).toEqual([]);
    edit('third-party/sources.json', (s) => { s.components[0].archives = []; });
    expect(problems()).toContain('no source archive for ELK');
  });

  it('fails on an unintended difference from the reviewed notices file', () => {
    appendFileSync(at(`third-party/${NOTICES}`), 'edited by hand\n');
    expect(problems()).toContain(`third-party/${NOTICES} differs from what the manifest produces`);
  });

  it('fails when installer licenses or font license texts change, or an unknown file appears', () => {
    appendFileSync(at('build/installer-licenses/NSIS.txt'), 'x');
    appendFileSync(at('src/renderer/public/licenses/OFL.txt'), 'x');
    put('src/renderer/public/licenses/new.txt', 'x');
    const found = problems();
    expect(found).toContain('SHA-256 of build/installer-licenses/NSIS.txt');
    expect(found).toContain('SHA-256 of src/renderer/public/licenses/OFL.txt');
    expect(found).toContain('unregistered file in the public folder: src/renderer/public/licenses/new.txt');
  });

  it('fails when dist/ is not what was recorded', () => {
    appendFileSync(at('dist/main/main.cjs'), 'changed\n');
    put('dist/renderer/stray.js', 'x');
    const found = problems();
    expect(found).toContain('dist/ changed after it was recorded: dist/main/main.cjs');
    expect(found).toContain('file in dist/ is not in the build record: dist/renderer/stray.js');
  });

  it('fails for a script that is not a recorded chunk (a worker bundle hides its modules)', () => {
    put('dist/renderer/assets/worker-1.js', 'self.onmessage = null;\n');
    edit('dist/third-party/renderer.json', (r) => { r.outputs['dist/renderer/assets/worker-1.js'] = sha256(readFileSync(at('dist/renderer/assets/worker-1.js'))); });
    expect(problems()).toContain('script without a module record (worker or copied file?): dist/renderer/assets/worker-1.js');
    edit('dist/third-party/renderer.json', (r) => { r.code = ['dist/renderer/assets/worker-1.js']; });
    expect(verify(root).problems).toEqual([]);
  });

  it('fails when a reviewed notice of bundled code is not shipped and no reason is given', () => {
    const line = 'Copyright (c) 2015 Someone Else';
    put('node_modules/alpha/index.js', `/* ${line} */\nexport default 1;\n`);
    put('third-party/reviewed-notice-lines.json', JSON.stringify({ 'alpha@1.0.0': [line] }));
    expect(problems()).toContain(`notice found in alpha@1.0.0 is not shipped with it: ${line}`);
    edit('third-party/manifest.json', (m) => { m.packages.find((p: { name: string }) => p.name === 'alpha').noticesCovered = [{ line, reason: 'covered elsewhere' }]; });
    expect(problems()).not.toContain('is not shipped with it');
  });

  describe('a reference to license terms inside bundled code', () => {
    // Shaped like the Babel notice inside DOMPurify: the code points at a license text kept somewhere else.
    const line = 'helper -- Copyright (c) 2014 Helper Authors -- license (MIT): https://example.invalid/helpers/LICENSE';
    const file = 'third-party/licenses/helper/LICENSE';
    const full = 'MIT License\n\nCopyright (c) 2014 Helper Authors\n\nPermission is hereby granted, free of charge.\n';
    const blob = (text: string) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
    const alpha = (m: any) => m.packages.find((p: any) => p.name === 'alpha');

    beforeEach(() => {
      put('node_modules/alpha/index.js', `/*! ${line} */\nexport const a = 1;\n//# sourceMappingURL=index.js.map\n`);
      put(file, full);
      edit('third-party/manifest.json', (m) => {
        alpha(m).lines.push(`Embedded notice: ${line}`);
        alpha(m).texts.push({ label: 'helper LICENSE', from: 'vendored', path: file, sha256: hash(file), source: { url: 'https://example.invalid/x', sha256: sha256(full), blob: blob(full) } });
      });
      json('third-party/reviewed-notice-lines.json', { 'alpha@1.0.0': [line.slice(line.indexOf('Copyright'))] });
      json('third-party/reviewed-license-refs.json', { 'alpha@1.0.0': [{ line, license: 'MIT', text: hash(file) }] });
      put(`third-party/${NOTICES}`, renderOutputs(root, loadConfig(root), []).get(NOTICES)!.toString('utf8'));
      buildRecords();
    });

    it('passes when the referred text is shipped', () => {
      expect(verify(root).problems).toEqual([]);
      expect(verify(root).outputs.get(NOTICES)!.toString()).toContain('Copyright (c) 2014 Helper Authors\n\nPermission is hereby granted');
    });

    it('fails when the text file is deleted', () => {
      unlinkSync(at(file));
      expect(problems()).toContain(`missing file: ${file}`);
    });

    it('fails when the text is removed from the manifest but the reference stays', () => {
      edit('third-party/manifest.json', (m) => { alpha(m).texts.pop(); });
      expect(problems()).toContain('alpha@1.0.0: the MIT text referred to is not in its section');
    });

    it('fails when the reference was never reviewed', () => {
      json('third-party/reviewed-license-refs.json', {});
      expect(problems()).toContain(`unreviewed license reference in alpha@1.0.0: ${line}`);
    });

    it('fails when a notice that only names the license stands in for the text', () => {
      put(file, `${line}\n`);
      edit('third-party/manifest.json', (m) => { Object.assign(alpha(m).texts.at(-1), { sha256: hash(file), source: undefined }); });
      edit('third-party/reviewed-license-refs.json', (r) => { r['alpha@1.0.0'][0].text = hash(file); });
      expect(problems()).toContain('alpha@1.0.0: the text referred to is not a MIT license text');
    });

    it('fails when the fetched text no longer matches its recorded hash, even if the manifest hash is updated', () => {
      put(file, `${full}changed\n`);
      expect(problems()).toContain(`SHA-256 of ${file} does not match the reviewed value`);
      edit('third-party/manifest.json', (m) => { alpha(m).texts.at(-1).sha256 = hash(file); });
      expect(problems()).toContain(`${file} is not the file recorded as fetched from`);
    });

    it('fails when the version changes and the reviewed reference no longer matches', () => {
      json('node_modules/alpha/package.json', { name: 'alpha', version: '1.0.1' });
      edit('third-party/manifest.json', (m) => { alpha(m).version = '1.0.1'; });
      expect(problems()).toContain('license references were reviewed for alpha@1.0.0, which is not in the manifest');
      expect(problems()).toContain(`unreviewed license reference in alpha@1.0.1: ${line}`);
    });

    it('fails for a reviewed reference that is no longer in the build', () => {
      put('node_modules/alpha/index.js', 'export const a = 1;\n//# sourceMappingURL=index.js.map\n');
      expect(problems()).toContain(`reviewed license reference is not in the build: alpha@1.0.0: ${line}`);
    });
  });

  it('fails without the build records', () => {
    unlinkSync(at('dist/third-party/renderer.json'));
    expect(problems()).toContain('build record missing');
  });

  it('checks the files installed next to the application', () => {
    const app = at('release/win-unpacked');
    const outputs = verify(root).outputs;
    for (const [name, content] of outputs) put(`release/win-unpacked/licenses/npm/${name}`, content.toString('utf8'));
    cpSync(at('build/installer-licenses'), path.join(app, 'licenses', 'installer'), { recursive: true });
    cpSync(at('LICENSE'), path.join(app, 'LICENSE.ANDW.txt'));
    cpSync(at('THIRD_PARTY_LICENSES.md'), path.join(app, 'THIRD_PARTY_LICENSES.md'));
    put('release/win-unpacked/LICENSE.electron.txt', 'e');
    put('release/win-unpacked/LICENSES.chromium.html', 'c');
    expect(verifyShipped(root, app)).toEqual([]);
    unlinkSync(path.join(app, 'licenses', 'npm', NOTICES));
    put('release/win-unpacked/licenses/npm/other.txt', 'x');
    appendFileSync(path.join(app, 'licenses', 'installer', 'NSIS.txt'), 'x');
    const found = verifyShipped(root, app).join('\n');
    expect(found).toContain(`not installed: licenses/npm/${NOTICES}`);
    expect(found).toContain('unexpected file in licenses/npm/: other.txt');
    expect(found).toContain('installed file differs from the reviewed one: licenses/installer/NSIS.txt');
  });

  it('refuses paths that leave their folder', () => {
    for (const bad of ['../LICENSE', 'a/../../x', path.join(root, 'LICENSE'), 'C:/Windows/win.ini', '', './LICENSE']) {
      expect(() => readInside(at('third-party'), bad), bad).toThrow(/unsafe path|missing file/);
    }
    edit('third-party/manifest.json', (m) => { m.packages[2].texts[0].path = 'third-party/licenses/../../LICENSE'; });
    expect(problems()).toContain('unsafe path');
    edit('third-party/manifest.json', (m) => { m.packages[2].texts[0].path = 'LICENSE'; });
    expect(problems()).toContain('unsafe path');
  });

  it('refuses a symbolic link or junction', () => {
    mkdirSync(at('outside'));
    writeFileSync(at('outside/LICENSE'), MIT('beta authors'));
    rmSync(at('third-party/licenses/beta'), { recursive: true });
    symlinkSync(at('outside'), at('third-party/licenses/beta'), 'junction');
    expect(problems()).toContain('symbolic link is not allowed');
  });
});

describe('third-party license materials of this repository', () => {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const config = () => loadConfig(repo);

  it('are consistent without a build: texts, hashes, copyright lines and the reviewed files', () => {
    expect(verifyStatic(repo, config()).problems).toEqual([]);
  });

  it('are reproducible', () => {
    const [a, b] = [renderOutputs(repo, config(), []), renderOutputs(repo, config(), [])];
    for (const [name, content] of a) expect(b.get(name)!.equals(content), name).toBe(true);
  });

  it('keep the elkjs source records and the EPL-1.0 distinction', () => {
    const { sources, manifest } = config();
    expect(sources.components.filter((c: any) => c.sourceRequired).flatMap((c: any) => c.archives)).toHaveLength(6);
    expect(sources.components.find((c: any) => c.component.startsWith('EMF')).license).toBe('EPL-1.0');
    expect(manifest.extraFiles[0].ship).toBe('EPL-1.0.html');
    expect(manifest.installerLicenses).toHaveLength(7);
  });

  it('ships the Babel license text referred to by the notice inside DOMPurify, unchanged', () => {
    const { manifest } = config();
    const entry = manifest.packages.find((p: any) => p.name === 'dompurify');
    const babel = entry.texts.find((t: any) => t.source?.repository === 'babel/babel');
    expect(babel.source.url).toContain(`/blob/${babel.source.commit}/packages/babel-helpers/LICENSE`);
    expect(sha256(readFileSync(path.join(repo, babel.path)))).toBe('4be9d87b56a306293223b490c0d0b245e9e94f39884147bf051a6c7b825aeb30');
    const notices = renderOutputs(repo, config(), []).get(NOTICES)!.toString();
    const section = notices.split(/^={20,}$/m).find((s) => s.trimStart().startsWith(`dompurify ${entry.version} `))!;
    expect(section).toContain(readFileSync(path.join(repo, babel.path), 'utf8').trim());
    expect(entry.license).toBe('(MPL-2.0 OR Apache-2.0)');
    expect(section).toContain('License chosen by ANDW: Apache-2.0');
  });

  it('fails for every reviewed license reference whose text is taken out of its section', () => {
    const references = Object.entries(config().licenseRefs) as [string, any[]][];
    expect(references.length).toBeGreaterThan(0);
    // All of them at once: one run of the real materials is slow enough to be worth doing only once.
    const damaged = config();
    const removed: string[] = [];
    for (const [key, records] of references) {
      const entry = damaged.manifest.packages.find((p: any) => `${p.name}@${p.version}` === key);
      for (const record of records) removed.push(`${key}: the ${record.license} text referred to is not in its section: ${record.line}`);
      entry.texts = entry.texts.filter((t: any) => !records.some((r) => r.text === t.sha256));
    }
    const found = verifyStatic(repo, damaged).problems;
    for (const problem of removed) expect(found).toContain(problem);
  });

  it.each([
    ['a changed version', (c: any) => { c.manifest.packages.find((p: any) => p.name === 'dompurify').version = '0.0.0-changed'; }, 'version mismatch'],
    ['a changed hash', (c: any) => { c.manifest.packages.find((p: any) => p.name === 'elkjs').texts[0].sha256 = '0'.repeat(64); }, 'elkjs@0.12.1: SHA-256'],
    ['a missing entry', (c: any) => { c.manifest.packages = c.manifest.packages.filter((p: any) => p.name !== 'cytoscape'); }, 'differs from what the manifest produces'],
    ['a lost copyright line', (c: any) => { c.manifest.packages[0].copyright.push('Copyright (c) 1999 Not In The Text'); }, 'copyright line is not in the shipped text'],
  ])('fail on %s (in-memory copy of the real manifest)', (_label, damage, expected) => {
    const damaged = config();
    damage(damaged);
    expect(verifyStatic(repo, damaged).problems.join('\n')).toContain(expected);
  });
});
