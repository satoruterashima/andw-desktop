// Third-party license gate: compares what was actually built (dist/third-party/*.json) with the reviewed manifest
// (third-party/manifest.json) and produces the files installed into licenses/npm/. Every mismatch is a problem;
// callers must stop when there is at least one. See docs/installer/THIRD_PARTY_MATERIALS.md.
//
// Limits (do not describe this as complete detection): inlined code is found only through source maps; code copied
// into a package without a source map or a copyright line is not detected and is covered by manual manifest entries.
// Helper code written by the Electron build tool is found only in the shape esbuild writes it (see buildHelperCode).
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export const RECORDS = ['dist/third-party/renderer.json', 'dist/third-party/electron.json'];
export const OUTPUT_DIR = 'dist/third-party/licenses-npm';
export const NOTICES = 'THIRD-PARTY-NOTICES.txt';
export const SOURCES_DOC = 'THIRD-PARTY-SOURCES-elkjs.txt';
export const SUMS = 'SHA256SUMS.txt';
const BAR = '='.repeat(78);
const LICENSE_FILE = /^(licen[sc]e|copying|notice|third[-_ ]?party)/i;
const NOTICE_LINE =
  /(?:copyright\b|©)[^\n]{0,100}?(?:19|20)\d\d[^\n]{0,80}|(?:19|20)\d\d[^\n]{0,20}copyright[^\n]{0,60}|@copyright[^\n]{0,80}|@license[^\n]{0,100}/gi;

// "Copyright (c) 2020", "© 2020", "(c) Cure53"; and "Copyright Name" (not the words of a license text).
const COPYRIGHT_SIGN = /(copyright\s*(\(c\)|©|\d)|©\s*\d|\(c\)\s*(\d{4}|Cure53))/i;
const COPYRIGHT_NAME = /^(?:\W{0,4})Copyright (?!License|Owner|Holder|Notice|Statement|Law)[A-Z]/;

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
// Line endings and the byte order mark differ between checkouts and platforms; nothing else is changed.
export const normalizeText = (data) => data.toString('utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n').trim();
export const textHash = (data) => sha256(normalizeText(data));
export const copyrightLines = (text) => [
  ...new Set(text.split('\n').map((l) => l.trim()).filter((l) => COPYRIGHT_SIGN.test(l) || COPYRIGHT_NAME.test(l))),
];
const slash = (p) => p.split('\\').join('/');

// Reads base/relative and nothing else: no absolute paths, no "..", no symbolic links or junctions on the way.
export function readInside(base, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || /^[a-z]:/i.test(relative)) throw new Error(`unsafe path: ${relative}`);
  const parts = slash(relative).split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) throw new Error(`unsafe path: ${relative}`);
  let current = base;
  for (const part of parts) {
    current = path.join(current, part);
    if (!existsSync(current) && !isLink(current)) throw new Error(`missing file: ${relative}`);
    if (isLink(current)) throw new Error(`symbolic link is not allowed: ${relative}`);
  }
  const inside = path.relative(realpathSync(base), realpathSync(current));
  if (inside.startsWith('..') || path.isAbsolute(inside)) throw new Error(`path leaves its folder: ${relative}`);
  return readFileSync(current);
}
function isLink(p) {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

export function listFiles(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) return [`${slash(path.relative(base, p))} (symbolic link)`];
    return e.isDirectory() ? listFiles(p, base) : [slash(path.relative(base, p))];
  }).sort();
}

const readJson = (root, file) => JSON.parse(readInside(root, file).toString('utf8'));
export function loadConfig(root) {
  return {
    manifest: readJson(root, 'third-party/manifest.json'),
    sources: readJson(root, 'third-party/sources.json'),
    reviewed: readJson(root, 'third-party/reviewed-notice-lines.json'),
    licenseRefs: readJson(root, 'third-party/reviewed-license-refs.json'),
  };
}

// "node_modules/a/node_modules/@b/c/dist/x.js" -> { name: "@b/c", dir: "node_modules/a/node_modules/@b/c" }
export function packageOf(modulePath) {
  const i = modulePath.lastIndexOf('node_modules/');
  if (i < 0) return null;
  const parts = modulePath.slice(i + 13).split('/');
  const name = parts[0]?.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
  return name ? { name, dir: modulePath.slice(0, i + 13) + name } : null;
}
const versionIn = (root, dir) => JSON.parse(readFileSync(path.join(root, dir, 'package.json'), 'utf8')).version;

// package-lock.json is large and asked about for every package: parse it again only when the file changed.
let lockCache = { id: '', keys: [] };
function lockKeys(root) {
  const file = path.join(root, 'package-lock.json');
  if (!existsSync(file)) return [];
  const { mtimeMs, size } = statSync(file);
  const id = `${file} ${mtimeMs} ${size}`;
  if (lockCache.id !== id) lockCache = { id, keys: Object.keys(JSON.parse(readFileSync(file, 'utf8')).packages ?? {}) };
  return lockCache.keys;
}

// Every installed copy of name@version, nested ones included (package-lock.json lists where they are).
function installedDirs(root, name, version) {
  const dirs = new Set([`node_modules/${name}`]);
  for (const key of lockKeys(root)) {
    if (key.endsWith(`node_modules/${name}`) && !key.split('/').includes('..')) dirs.add(key);
  }
  return [...dirs].filter((d) => existsSync(path.join(root, d, 'package.json')) && versionIn(root, d) === version);
}

// The helper code a build tool wrote into a bundle (esbuild: __commonJS, __toESM, ...). It is not a module, so no
// build record or source map lists it: it is read from the built file. Every top-level declaration of a "__" name
// counts, with the lines that belong to it.
export function buildHelperCode(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const names = [];
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const name = lines[i].match(/^(?:var|let|const|function)\s+(__\w+)/)?.[1];
    if (!name) continue;
    let end = i + 1;
    while (end < lines.length && /^(\s|[)\]}])/.test(lines[end])) end++;
    names.push(name);
    blocks.push(lines.slice(i, end).join('\n'));
    i = end - 1;
  }
  return { names, sha256: sha256(blocks.join('\n')) };
}

const ELECTRON_SCRIPT = /^dist\/(main|preload)\/.*\.[cm]?js$/;

// What the records contain: packages (name@version), build helper code, first-party files and anything else.
export function readBundle(root) {
  const problems = [];
  const modules = new Set();
  const outputs = {};
  const code = new Set();
  const builders = {};
  for (const file of RECORDS) {
    if (!existsSync(path.join(root, file))) { problems.push(`build record missing (run "npm run build"): ${file}`); continue; }
    const record = readJson(root, file);
    for (const m of record.modules) modules.add(m);
    Object.assign(outputs, record.outputs);
    Object.assign(builders, record.builders);
    for (const f of record.code ?? []) code.add(f);
  }
  const packages = new Map();
  const virtual = [];
  const local = [];
  const unknown = [];
  for (const m of [...modules].sort()) {
    if (m.startsWith('virtual:')) { virtual.push(m); continue; }
    const pkg = m.startsWith('node_modules/') ? packageOf(m) : null;
    if (!pkg) {
      (m.startsWith('src/') && !m.split('/').includes('..') ? local : unknown).push(m);
      continue;
    }
    if (!existsSync(path.join(root, m)) || m.split('/').includes('..')) { unknown.push(m); continue; }
    const key = `${pkg.name}@${versionIn(root, pkg.dir)}`;
    const entry = packages.get(key) ?? { key, name: pkg.name, version: key.slice(pkg.name.length + 1), dirs: new Set(), files: [] };
    entry.dirs.add(pkg.dir);
    entry.files.push(m);
    packages.set(key, entry);
  }
  return { problems, modules: [...modules], outputs, code, builders, packages, virtual, local, unknown };
}

function sourceMapOf(root, file) {
  const code = readFileSync(path.join(root, file), 'utf8');
  const url = code.match(/\/\/# sourceMappingURL=(?!data:)(\S+)\s*$/)?.[1];
  const mapFile = url ? path.posix.join(path.posix.dirname(file), url) : `${file}.map`;
  if (!mapFile.startsWith('node_modules/') || !existsSync(path.join(root, mapFile))) return null;
  return { mapFile, map: JSON.parse(readFileSync(path.join(root, mapFile), 'utf8')) };
}

// Packages that a source map shows inside another package's file.
export function detectInlined(root, packages) {
  const found = new Map();
  for (const host of packages.values()) {
    for (const file of host.files) {
      const loaded = sourceMapOf(root, file);
      if (!loaded) continue;
      for (const source of loaded.map.sources ?? []) {
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(loaded.mapFile), loaded.map.sourceRoot ?? '', source ?? ''));
        const inner = resolved.includes('node_modules/') ? packageOf(resolved) : null;
        if (!inner || inner.name === host.name) continue;
        // pnpm folder names carry the version: ".pnpm/@scope+name@1.2.3_peer@9.9.9/".
        const pnpm = resolved.match(new RegExp(`\\.pnpm/${inner.name.replace('/', '\\+')}@(\\d[^/_()]*)`))?.[1] ?? null;
        found.set(`${host.key} ${inner.name} ${pnpm}`, { host: host.key, name: inner.name, version: pnpm });
      }
    }
  }
  return [...found.values()].sort((a, b) => `${a.host} ${a.name}`.localeCompare(`${b.host} ${b.name}`));
}

// Copyright / @license lines inside the bundled code itself (and the original sources of its source maps).
export function noticeLines(root, bundle) {
  const found = new Map();
  const add = (key, text) => {
    for (const match of text.matchAll(NOTICE_LINE)) {
      const line = match[0].replace(/[\t ]+/g, ' ').replace(/[\s*/\\"'`;,)]+$/, '').trim();
      if (!found.has(key)) found.set(key, new Set());
      found.get(key).add(line);
    }
  };
  for (const pkg of bundle.packages.values()) {
    for (const file of pkg.files) {
      add(pkg.key, readFileSync(path.join(root, file), 'utf8'));
      const loaded = sourceMapOf(root, file);
      for (const content of loaded?.map.sourcesContent ?? []) if (content) add(pkg.key, content);
    }
  }
  for (const file of bundle.local) if (existsSync(path.join(root, file))) add('first-party', readFileSync(path.join(root, file), 'utf8'));
  return Object.fromEntries([...found.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, [...v].sort()]));
}

// Comment lines in the bundled code that name or point at license terms. A copyright line alone does not show that
// the permission text it refers to is shipped, so each of these has to be tied to a text.
const LICENSE_REFERENCE = /SPDX-License-Identifier|\blicen[cs]ed\b|released under|\b(MIT|ISC|BSD|Apache|MPL|EPL|GPL|Mozilla Public|Eclipse Public)\b[^\n]{0,20}\blicen[cs]e\b|\blicen[cs]e\b[^\n]{0,20}(\b(MIT|ISC|BSD|Apache)\b|https?:\/\/)|\bsee\b[^\n]{0,60}\blicen[cs]e/i;
const COMMENT = /\/\*[\s\S]*?\*\/|(?<![:\\'"`\w])\/\/[^\n]*/g;

export function licenseReferences(root, bundle) {
  const found = new Map();
  for (const pkg of bundle.packages.values()) {
    for (const file of pkg.files) {
      const texts = [readFileSync(path.join(root, file), 'utf8'), ...(sourceMapOf(root, file)?.map.sourcesContent ?? []).filter(Boolean)];
      for (const text of texts) {
        for (const comment of text.match(COMMENT) ?? []) {
          for (const raw of comment.split('\n')) {
            if (!LICENSE_REFERENCE.test(raw)) continue;
            if (!found.has(pkg.key)) found.set(pkg.key, new Set());
            found.get(pkg.key).add(raw.replace(/^[\s/*!]+|[\s*/]+$/g, '').replace(/\s+/g, ' '));
          }
        }
      }
    }
  }
  return Object.fromEntries([...found.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, [...v].sort()]));
}

// A phrase from the permission grant itself: a notice that only names a license does not pass for its text.
const PERMISSION_TEXT = {
  'MIT': /Permission is hereby granted, free of charge/,
  'ISC': /Permission to use, copy, modify/,
  'Apache-2.0': /TERMS AND CONDITIONS FOR USE, REPRODUCTION/,
  'EPL-2.0': /Eclipse Public License - v 2\.0/,
};

function checkLicenseRefs(root, config, bundle, problems) {
  for (const [key, records] of Object.entries(config.licenseRefs)) {
    const entry = config.manifest.packages.find((p) => `${p.name}@${p.version}` === key);
    if (!entry) { problems.push(`license references were reviewed for ${key}, which is not in the manifest`); continue; }
    for (const record of records) {
      const signature = PERMISSION_TEXT[record.license];
      const text = entry.texts.find((t) => t.sha256 === record.text);
      if (!signature) problems.push(`${key}: unknown license in a reviewed reference: ${record.license}`);
      else if (!text) problems.push(`${key}: the ${record.license} text referred to is not in its section: ${record.line}`);
      else {
        const body = loadText(root, entry, text, problems, bundle?.packages.get(key) ? [...bundle.packages.get(key).dirs] : null);
        if (body !== null && !signature.test(body.replace(/\s+/g, ' '))) problems.push(`${key}: the text referred to is not a ${record.license} license text: ${record.line}`);
      }
    }
  }
  // A notice taken out of a fetched file is a part of that file, and the file is kept as fetched.
  for (const text of config.manifest.packages.flatMap((p) => p.texts ?? [])) {
    if (!text.excerptOf) continue;
    const from = text.excerptOf;
    try {
      if (!slash(from.path).startsWith('third-party/licenses/')) throw new Error(`unsafe path: ${from.path}`);
      const original = readInside(root, from.path);
      const blob = createHash('sha1').update(`blob ${original.length}\0`).update(original).digest('hex');
      if (sha256(original) !== from.sha256 || blob !== from.blob) problems.push(`${from.path} is not the file recorded as fetched from ${from.url}`);
      const excerpt = readInside(root, text.path);
      if (!excerpt.length || !original.includes(excerpt)) problems.push(`${text.path} is not part of ${from.path}`);
    } catch (error) {
      problems.push(error.message);
    }
  }
  // A text fetched from elsewhere keeps the exact bytes it was fetched with.
  for (const text of config.manifest.packages.flatMap((p) => p.texts ?? [])) {
    if (!text.source) continue;
    try {
      const content = readInside(root, text.path);
      const blob = createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
      if (sha256(content) !== text.source.sha256 || blob !== text.source.blob) problems.push(`${text.path} is not the file recorded as fetched from ${text.source.url}`);
    } catch (error) {
      problems.push(error.message);
    }
  }
}

// A build tool whose helper code is shipped needs its own section, carrying the license file of the installed
// version exactly, and the record of where that file was published. Needs no build.
function checkBuildTools(root, config, problems) {
  for (const helper of config.manifest.buildHelpers ?? []) {
    const entry = config.manifest.packages.find((p) => `${p.name}@${p.version}` === helper.package);
    if (!helper.package.startsWith(`${helper.tool}@`)) problems.push(`build tool record is inconsistent: ${helper.tool} / ${helper.package}`);
    if (!entry) { problems.push(`build helper code of ${helper.package} has no manifest entry (its license would not be shipped)`); continue; }
    const dirs = installedDirs(root, entry.name, entry.version);
    if (!dirs.length) { problems.push(`build tool version mismatch: ${helper.package} is not installed`); continue; }
    const section = renderPackage(root, entry, [], null);
    for (const dir of dirs) {
      const files = readdirSync(path.join(root, dir), { withFileTypes: true }).filter((f) => f.isFile() && LICENSE_FILE.test(f.name));
      if (!files.length) problems.push(`${helper.package}: the build tool has no license file`);
      for (const f of files) {
        if (!section.includes(normalizeText(readInside(root, `${dir}/${f.name}`)))) problems.push(`${helper.package}: the license file of the build tool is not shipped in full: ${f.name}`);
      }
    }
    const signature = PERMISSION_TEXT[entry.license];
    if (!signature?.test(section.replace(/\s+/g, ' '))) problems.push(`${helper.package}: no ${entry.license} permission text in its section`);
    const upstream = helper.upstream;
    if (!upstream?.url || !upstream.commit) { problems.push(`${helper.package}: the published source of the license file is not recorded`); continue; }
    try {
      const content = readInside(root, `${dirs[0]}/${upstream.path}`);
      const blob = createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
      if (sha256(content) !== upstream.sha256 || blob !== upstream.blob) problems.push(`${helper.package}: ${upstream.path} is not the file published at ${upstream.url}`);
    } catch (error) {
      problems.push(error.message);
    }
  }
}

// The helper code in the built Electron scripts must be the reviewed code, made by the reviewed version of the tool.
function checkBuildHelpers(root, manifest, bundle, scripts, problems) {
  const reviewed = manifest.buildHelpers ?? [];
  for (const f of scripts) {
    const text = readFileSync(path.join(root, f), 'utf8');
    const found = buildHelperCode(text);
    const built = bundle.builders[f];
    if (!built?.tool || !built.version) {
      problems.push(`no record of the tool that built ${f}${found.names.length ? ` (it contains build helper code: ${found.names.join(', ')})` : ''}`);
      continue;
    }
    const review = reviewed.find((h) => h.tool === built.tool);
    if (!review) { problems.push(`${f} was built with ${built.tool}, whose helper code has not been reviewed`); continue; }
    if (`${built.tool}@${built.version}` !== review.package) problems.push(`build tool version changed: ${f} was built with ${built.tool}@${built.version}, reviewed ${review.package}`);
    // Without these comments the output is minified or made differently, and helper names cannot be relied on.
    if (!/^\/\/ src\//m.test(text)) problems.push(`helper code cannot be inspected in ${f}: no source comments (minified or made another way)`);
    const expected = review.outputs[f];
    if (!expected) problems.push(`helper code of ${f} has not been reviewed`);
    else if (expected.sha256 !== found.sha256 || expected.helpers.join() !== found.names.join()) {
      problems.push(`build helper code changed in ${f}: now [${found.names.join(', ')}] ${found.sha256.slice(0, 12)}, reviewed [${expected.helpers.join(', ')}] ${expected.sha256.slice(0, 12)}`);
    }
  }
  for (const review of reviewed) for (const f of Object.keys(review.outputs)) if (!scripts.includes(f)) problems.push(`reviewed build output is missing: ${f}`);
}

// ---- reviewed texts -> installed files -------------------------------------------------------------------------

const byKey = (a, b) => (a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name));

function loadText(root, owner, text, problems, packageDirs) {
  try {
    if (text.from === 'package') {
      const dirs = packageDirs ?? installedDirs(root, owner.name, owner.version);
      if (!dirs.length) { problems.push(`${owner.name}@${owner.version}: this version is not installed (version mismatch)`); return null; }
      const contents = dirs.map((dir) => readInside(root, `${dir}/${text.path}`));
      if (contents.some((c) => textHash(c) !== text.sha256)) { problems.push(`${owner.name}@${owner.version}: SHA-256 of ${text.path} does not match the reviewed value`); return null; }
      return normalizeText(contents[0]);
    }
    if (!slash(text.path).startsWith('third-party/licenses/')) throw new Error(`unsafe path: ${text.path}`);
    const content = readInside(root, text.path);
    if (textHash(content) !== text.sha256) { problems.push(`SHA-256 of ${text.path} does not match the reviewed value`); return null; }
    return normalizeText(content);
  } catch (error) {
    problems.push(`${owner.name ?? owner.id}: ${error.message}`);
    return null;
  }
}

function renderPackage(root, entry, problems, packageDirs) {
  const out = [`${entry.name} ${entry.version}   [${entry.license}]${entry.headerSuffix ?? ''}`, ...(entry.lines ?? [])];
  const bodies = [];
  if (!entry.texts?.length) problems.push(`${entry.name}@${entry.version}: no license text`);
  for (const text of entry.texts ?? []) {
    const body = loadText(root, entry, text, problems, packageDirs);
    if (body === null) continue;
    if (!body) problems.push(`${entry.name}@${entry.version}: empty license text ${text.path}`);
    bodies.push(body);
    out.push('', ...(text.label ? [`--- ${text.label} ---`] : []), body);
  }
  const all = [...(entry.lines ?? []), ...bodies].join('\n');
  if (!entry.copyright?.length && !entry.noCopyrightReason) problems.push(`${entry.name}@${entry.version}: no copyright line recorded`);
  for (const line of entry.copyright ?? []) if (!all.includes(line)) problems.push(`${entry.name}@${entry.version}: copyright line is not in the shipped text: ${line}`);
  return out.join('\n');
}

export function renderNotices(root, manifest, problems, bundle = null) {
  const sections = [manifest.header.join('\n')];
  for (const entry of [...manifest.packages].sort(byKey)) {
    const bundled = bundle?.packages.get(`${entry.name}@${entry.version}`);
    sections.push(renderPackage(root, entry, problems, bundled ? [...bundled.dirs] : null));
  }
  for (const section of manifest.components) {
    const body = loadText(root, section, section, problems);
    if (body !== null) sections.push(body);
  }
  return `${sections.join(`\n${BAR}\n`)}\n`;
}

export function renderSourcesDoc(sources) {
  const lines = [...sources.document.header, ''];
  for (const c of sources.components) {
    lines.push(`${c.component} ${c.version} (${c.license})${c.archives.length ? '' : ' - source code not included (the license does not require it)'}`);
    for (const a of c.archives) lines.push(`  ${a.file}`, `    SHA-256 ${a.sha256}`, `    ${a.url}`);
    lines.push('');
  }
  lines.push(...sources.document.footer);
  return `${lines.join('\n')}\n`;
}

// The files of licenses/npm/, rendered from the reviewed manifest only.
export function renderOutputs(root, config, problems, bundle = null) {
  const outputs = new Map();
  outputs.set(NOTICES, Buffer.from(renderNotices(root, config.manifest, problems, bundle), 'utf8'));
  outputs.set(SOURCES_DOC, Buffer.from(renderSourcesDoc(config.sources), 'utf8'));
  for (const extra of config.manifest.extraFiles) {
    try {
      const content = readInside(root, extra.path);
      if (sha256(content) !== extra.sha256) problems.push(`SHA-256 of ${extra.path} does not match the reviewed value`);
      outputs.set(extra.ship, content);
    } catch (error) {
      problems.push(error.message);
    }
  }
  const sums = [...outputs.keys()].sort().map((f) => `${sha256(outputs.get(f))}  ${f}\n`).join('');
  outputs.set(SUMS, Buffer.from(sums, 'utf8'));
  return outputs;
}

function pinned(root, entry, problems) {
  try {
    const content = readInside(root, entry.path);
    if ((entry.text ? textHash(content) : sha256(content)) !== entry.sha256) problems.push(`SHA-256 of ${entry.path} does not match the reviewed value`);
  } catch (error) {
    problems.push(error.message);
  }
}

// Checks that need no build: texts, hashes, copyright lines, reviewed output, pinned files, source records.
export function verifyStatic(root, config = loadConfig(root), bundle = null) {
  const problems = [];
  const { manifest, sources } = config;
  const keys = new Set();
  for (const entry of manifest.packages) {
    const key = `${entry.name}@${entry.version}`;
    if (keys.has(key)) problems.push(`duplicate manifest entry: ${key}`);
    keys.add(key);
    const dirs = bundle?.packages.get(key)?.dirs ?? installedDirs(root, entry.name, entry.version);
    // Every license / notice file of the package must be shipped, or excluded with a reason.
    for (const dir of dirs) {
      const listed = new Set([...entry.texts.filter((t) => t.from === 'package').map((t) => t.path), ...(entry.excludedFiles ?? []).filter((x) => x.reason).map((x) => x.path)]);
      for (const f of readdirSync(path.join(root, dir), { withFileTypes: true })) {
        if (f.isFile() && LICENSE_FILE.test(f.name) && !listed.has(f.name) && !entry.vendoredReplaces?.includes(f.name)) problems.push(`${key}: license/notice file is not shipped: ${f.name}`);
      }
    }
  }
  checkLicenseRefs(root, config, bundle, problems);
  checkBuildTools(root, config, problems);
  const outputs = renderOutputs(root, config, problems, bundle);
  for (const name of [NOTICES, SOURCES_DOC]) {
    const reviewedFile = path.join(root, 'third-party', name);
    if (!existsSync(reviewedFile)) problems.push(`reviewed file missing: third-party/${name}`);
    else if (normalizeText(readFileSync(reviewedFile)) !== normalizeText(outputs.get(name))) problems.push(`third-party/${name} differs from what the manifest produces (review, then "npm run licenses:update")`);
  }
  for (const entry of [...manifest.installerLicenses, ...manifest.assets.filter((a) => a.path)]) pinned(root, entry, problems);
  const installerDir = listFiles(path.join(root, 'build', 'installer-licenses'));
  const expected = manifest.installerLicenses.map((e) => path.posix.basename(e.path)).sort();
  if (JSON.stringify(installerDir) !== JSON.stringify(expected)) problems.push(`build/installer-licenses has unexpected or missing files: ${installerDir.join(', ')}`);
  const publicFiles = listFiles(path.join(root, 'src', 'renderer', 'public')).map((f) => `src/renderer/public/${f}`);
  for (const f of publicFiles) if (!manifest.assets.some((a) => a.path === f)) problems.push(`unregistered file in the public folder: ${f}`);
  for (const f of listFiles(path.join(root, 'src')).filter((x) => x.endsWith('.css'))) {
    const css = readFileSync(path.join(root, 'src', f), 'utf8');
    for (const [, target] of css.matchAll(/@import\s+(?:url\()?\s*['"]([^'"]+)['"]/g)) if (!target.startsWith('.')) problems.push(`src/${f}: @import of a package or URL cannot be tracked: ${target}`);
  }
  // elkjs and the components compiled into it
  for (const component of sources.components) {
    if (!component.version || !component.license) problems.push(`sources.json: version or license missing for ${component.component}`);
    if (component.sourceRequired && !component.archives.length) problems.push(`sources.json: no source archive for ${component.component}`);
    for (const a of component.archives) if (!a.file || !/^https:\/\//.test(a.url ?? '') || !/^[0-9a-f]{64}$/.test(a.sha256 ?? '')) problems.push(`sources.json: incomplete archive record for ${component.component}`);
  }
  const host = sources.host;
  if (!keys.has(host)) problems.push(`sources.json is for ${host}, which is not in the manifest (version mismatch)`);
  for (const section of manifest.components) if (section.requires && !keys.has(section.requires)) problems.push(`component "${section.id}" was reviewed for ${section.requires}, which is not in the manifest`);
  return { problems, outputs };
}

// Checks that compare the manifest with the build.
export function verifyBundle(root, config, bundle) {
  const problems = [...bundle.problems];
  const { manifest, reviewed } = config;
  const entries = new Map(manifest.packages.map((p) => [`${p.name}@${p.version}`, p]));
  const inlined = new Set(manifest.inlines.map((i) => `${i.name}@${i.version}`));

  for (const m of bundle.unknown) problems.push(`unknown origin: ${m}`);
  for (const v of bundle.virtual) if (!manifest.virtualModules.some((x) => x.id === v)) problems.push(`unknown build helper code: ${v}`);
  for (const helper of manifest.virtualModules) {
    const at = helper.package.lastIndexOf('@');
    if (!installedDirs(root, helper.package.slice(0, at), helper.package.slice(at + 1)).length) problems.push(`build helper version mismatch: ${helper.package}`);
    if (!entries.has(helper.package)) problems.push(`build helper has no manifest entry: ${helper.package}`);
  }
  for (const [key, pkg] of bundle.packages) if (!entries.has(key)) problems.push(`unregistered third-party code in the build: ${key} (${pkg.files[0]})`);
  for (const [key, entry] of entries) {
    const used = bundle.packages.has(key) || inlined.has(key) || manifest.virtualModules.some((v) => v.package === key)
      || (manifest.buildHelpers ?? []).some((h) => h.package === key);
    if (!used) problems.push(`manifest entry is not part of the build: ${key}`);
    if (entry.origin === 'direct' && !bundle.packages.has(key) && !inlined.has(key)) problems.push(`manifest entry is not part of the build: ${key}`);
  }

  // Code inlined into other packages: found by source map, or declared by hand for a fixed host version.
  const detected = detectInlined(root, bundle.packages);
  const hosts = new Set([...bundle.packages.keys()]);
  for (const d of detected) {
    if (manifest.sourceAliases.some((a) => a.host === d.host && a.name === d.name && a.reason)) continue;
    const match = manifest.inlines.find((i) => i.host === d.host && i.name === d.name);
    if (!match) problems.push(`unregistered code inlined into ${d.host}: ${d.name}${d.version ? `@${d.version}` : ''}`);
    else if (d.version && d.version !== match.version) problems.push(`inlined version mismatch in ${d.host}: ${d.name} is ${d.version}, manifest says ${match.version}`);
  }
  for (const i of manifest.inlines) {
    if (!hosts.has(i.host)) problems.push(`inlined entry ${i.name}@${i.version} was reviewed for ${i.host}, which is not in the build (version mismatch)`);
    if (!entries.has(`${i.name}@${i.version}`)) problems.push(`inlined code has no manifest entry: ${i.name}@${i.version}`);
    if (i.detect === 'sourcemap' && !detected.some((d) => d.host === i.host && d.name === i.name)) problems.push(`inlined entry is no longer detected: ${i.name} in ${i.host}`);
  }

  const references = licenseReferences(root, bundle);
  for (const [key, found] of Object.entries(references)) {
    for (const line of found) if (!config.licenseRefs[key]?.some((r) => r.line === line)) problems.push(`unreviewed license reference in ${key}: ${line}`);
  }
  for (const [key, records] of Object.entries(config.licenseRefs)) {
    for (const r of records) if (!references[key]?.includes(r.line)) problems.push(`reviewed license reference is not in the build: ${key}: ${r.line}`);
  }

  const lines = noticeLines(root, bundle);
  // Reviewing a notice is not enough: it must be in the package's section, or say why it does not have to be.
  for (const entry of manifest.packages) {
    const key = `${entry.name}@${entry.version}`;
    const section = renderPackage(root, entry, [], bundle.packages.get(key) ? [...bundle.packages.get(key).dirs] : null).replace(/[\t ]+/g, ' ');
    for (const line of lines[key] ?? []) {
      if (!section.includes(line) && !entry.noticesCovered?.some((c) => c.line === line && c.reason)) problems.push(`notice found in ${key} is not shipped with it: ${line}`);
    }
  }
  for (const [key, found] of Object.entries(lines)) {
    for (const line of found) if (!reviewed[key]?.includes(line)) problems.push(`unreviewed copyright/license notice in ${key}: ${line}`);
  }

  for (const pin of manifest.pinnedFiles) {
    const pkg = bundle.packages.get(pin.package);
    if (!pkg) { problems.push(`pinned file: ${pin.package} is not in the build (version mismatch)`); continue; }
    for (const dir of pkg.dirs) pinned(root, { path: `${dir}/${pin.path}`, sha256: pin.sha256 }, problems);
  }

  // The records must describe the files that will be packaged, and every non-code file must be a known asset.
  const onDisk = ['main', 'preload', 'renderer'].flatMap((d) => listFiles(path.join(root, 'dist', d)).map((f) => `dist/${d}/${f}`));
  const assetHashes = new Set(manifest.assets.map((a) => a.sha256));
  for (const f of onDisk) {
    if (!(f in bundle.outputs)) { problems.push(`file in dist/ is not in the build record: ${f}`); continue; }
    const content = readFileSync(path.join(root, f));
    if (sha256(content) !== bundle.outputs[f]) problems.push(`dist/ changed after it was recorded: ${f}`);
    // Renderer scripts must be chunks of the recorded build: what is inside a worker bundle is not recorded.
    if (f.startsWith('dist/renderer/') && /\.[cm]?js$/.test(f) && !bundle.code.has(f)) problems.push(`script without a module record (worker or copied file?): ${f}`);
    if (!/\.(c?js|html|css)$/.test(f) && !assetHashes.has(sha256(content)) && !assetHashes.has(textHash(content))) problems.push(`unregistered asset in the build: ${f}`);
  }
  for (const f of Object.keys(bundle.outputs)) if (!onDisk.includes(f)) problems.push(`recorded build file is missing: ${f}`);
  checkBuildHelpers(root, manifest, bundle, onDisk.filter((f) => ELECTRON_SCRIPT.test(f)), problems);
  return { problems, detected };
}

// Source archives prepared next to the installer (npm run dist:win:sources).
export function verifyArchives(root, sources, dir = path.join(root, 'release', 'third-party-sources')) {
  const problems = [];
  for (const a of [...sources.components.flatMap((c) => c.archives), ...sources.installer]) {
    try {
      if (sha256(readInside(dir, a.file)) !== a.sha256) problems.push(`source archive has the wrong SHA-256: ${a.file}`);
    } catch (error) {
      problems.push(`source archive is not prepared (npm run dist:win:sources): ${error.message}`);
    }
  }
  return problems;
}

export function verify(root, { requireArchives = false } = {}) {
  let config;
  try {
    config = loadConfig(root);
  } catch (error) {
    return { problems: [`third-party configuration cannot be read: ${error.message}`], outputs: new Map(), summary: null };
  }
  const bundle = readBundle(root);
  const fixed = verifyStatic(root, config, bundle);
  const built = verifyBundle(root, config, bundle);
  const archives = requireArchives ? verifyArchives(root, config.sources) : [];
  const inlinedOnly = config.manifest.inlines.filter((i) => !bundle.packages.has(`${i.name}@${i.version}`));
  const summary = {
    bundledModules: bundle.modules.length,
    bundledPackages: bundle.packages.size,
    inlinedRecords: config.manifest.inlines.length,
    inlinedBySourceMap: config.manifest.inlines.filter((i) => i.detect === 'sourcemap').length,
    inlinedByHand: config.manifest.inlines.filter((i) => i.detect === 'manual').length,
    inlinedOnlyPackages: new Set(inlinedOnly.map((i) => `${i.name}@${i.version}`)).size,
    detectedByThisRun: built.detected.length,
    manifestPackages: config.manifest.packages.length,
    componentSections: config.manifest.components.length,
    buildToolsWithHelperCode: (config.manifest.buildHelpers ?? []).map((h) => h.package),
    unregisteredPackages: [...bundle.packages.keys()].filter((k) => !config.manifest.packages.some((p) => `${p.name}@${p.version}` === k)).length,
    unknownModules: bundle.unknown.length,
    licenseReferences: Object.values(config.licenseRefs).flat().length,
    openLicenseReferences: Object.values(config.licenseRefs).flat().filter((r) => r.open).length,
  };
  return { problems: [...new Set([...fixed.problems, ...built.problems, ...archives])], outputs: fixed.outputs, summary };
}

// The files next to ANDW.exe in a packaged application.
export function verifyShipped(root, appDir) {
  const problems = [];
  const config = loadConfig(root);
  const expected = renderOutputs(root, config, problems);
  const npmDir = path.join(appDir, 'licenses', 'npm');
  const present = listFiles(npmDir);
  for (const f of present) if (!expected.has(f)) problems.push(`unexpected file in licenses/npm/: ${f}`);
  const same = (installed, content) => {
    try {
      if (sha256(readInside(appDir, installed)) !== sha256(content)) problems.push(`installed file differs from the reviewed one: ${installed}`);
    } catch (error) {
      problems.push(`not installed: ${installed} (${error.message})`);
    }
  };
  for (const [name, content] of expected) same(`licenses/npm/${name}`, content);
  for (const e of config.manifest.installerLicenses) same(`licenses/installer/${path.posix.basename(e.path)}`, readFileSync(path.join(root, e.path)));
  const installer = listFiles(path.join(appDir, 'licenses', 'installer'));
  if (installer.length !== config.manifest.installerLicenses.length) problems.push(`licenses/installer/ has ${installer.length} files, expected ${config.manifest.installerLicenses.length}`);
  same('LICENSE.ANDW.txt', readFileSync(path.join(root, 'LICENSE')));
  same('THIRD_PARTY_LICENSES.md', readFileSync(path.join(root, 'THIRD_PARTY_LICENSES.md')));
  for (const f of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) if (!existsSync(path.join(appDir, f))) problems.push(`not installed: ${f}`);
  return problems;
}
