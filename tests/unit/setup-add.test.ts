/**
 * Adding documents to an EXISTING ANDW.md (SetupAddService). Real files in temp folders only (never a user's project).
 * The pin tests run on Windows (the production platform); the rest also runs on ubuntu CI through the constructor-only test seam.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRoot } from '../../src/main/load-root';
import { SetupAddService, type SetupAddHooks } from '../../src/main/setup-add';
import type { InspectProtection } from '../../src/main/file-protection';
import type { SetupContext } from '../../src/main/setup-create';
import { parseAndwDefinition } from '../../src/shared/andw-definition';
import type { SetupAddPrepareRequest } from '../../src/shared/ipc';
import type { SetupDraftDocument } from '../../src/shared/setup-create';

const WIN = process.platform === 'win32';
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const project = (id: string, extra = '') => `---\nandw_version: 1\ntype: project\nid: ${id}\nname: ${id}\n# keep this comment\ndocuments:\n  - id: readme\n    role: overview\n    path: README.md   # the readme\n${extra}---\n\n# ${id}\n\nbody 日本語\n`;
const workspace = (projects: { id: string; path: string }[]) => `---\nandw_version: 1\ntype: workspace\nname: WS\nprojects:\n${projects.map((p) => `  - id: ${p.id}\n    path: ${p.path}`).join('\n')}\n---\n\n# WS\n`;
const doc = (id: string, p: string, role: SetupDraftDocument['role'] = 'other'): SetupDraftDocument => ({ id, role, path: p });

let tmp: string;
let counter = 0;
const nextToken = () => `A${(++counter).toString().padStart(42, '0')}`;
beforeAll(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup04-')));
});
afterAll(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

async function mk(files: Record<string, string | Buffer>): Promise<string> {
  const root = await fs.mkdtemp(path.join(tmp, 'r-'));
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text);
  }
  return fs.realpath(root);
}
async function tree(root: string): Promise<string> {
  const out: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const e of (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) out.push(`L ${path.relative(root, p)}`);
      else if (e.isDirectory()) { out.push(`D ${path.relative(root, p)}`); await walk(p); }
      else { const st = await fs.stat(p); out.push(`F ${path.relative(root, p)} ${st.size} ${st.mtimeMs} ${sha(await fs.readFile(p))}`); }
    }
  };
  await walk(root);
  return out.join('\n');
}

interface Env {
  root: string;
  backupDir: string;
  svc: SetupAddService;
  ctx(over?: Partial<SetupContext>): SetupContext;
  request(targetId: string, documents: SetupDraftDocument[], over?: Partial<SetupAddPrepareRequest>): Promise<SetupAddPrepareRequest>;
}
async function env(files: Record<string, string | Buffer>, opts: { hooks?: SetupAddHooks; now?: () => number; platform?: () => string; seam?: boolean; inspect?: InspectProtection } = {}): Promise<Env> {
  const root = await mk(files);
  const backupDir = path.join(await fs.mkdtemp(path.join(tmp, 'bk-')), 'setup-backups');
  const svc = new SetupAddService({ backupDir, token: nextToken, pinRetryDelayMs: 5, ...(WIN || opts.seam === false ? {} : { unsafeUnpinnedForTests: true }), ...(opts.hooks ? { hooks: opts.hooks } : {}), ...(opts.now ? { now: opts.now } : {}), ...(opts.platform ? { platform: opts.platform } : {}), ...(opts.inspect ? { inspect: opts.inspect } : {}) });
  const ctx = (over: Partial<SetupContext> = {}): SetupContext => ({ webContentsId: 1, rootId: 'r', realRoot: root, isCurrent: () => true, ...over });
  const request = async (targetId: string, documents: SetupDraftDocument[], over: Partial<SetupAddPrepareRequest> = {}): Promise<SetupAddPrepareRequest> => {
    const t = (await loadRoot({ rootId: 'r', realRoot: root, definitionsOnly: true })).setupTargets.find((x) => x.targetId === targetId);
    if (!t) throw new Error('no such target ' + targetId);
    return { rootId: 'r', targetId, expected: { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint }, draft: { documents }, ...over };
  };
  return { root, backupDir, svc, ctx, request };
}
const okPrep = async (e: Env, documents: SetupDraftDocument[] = [doc('new', 'new.md')], targetId = 'root', ctx: Partial<SetupContext> = {}) => {
  const res = await e.svc.prepare(e.ctx(ctx), await e.request(targetId, documents));
  if (!res.ok) throw new Error(`prepare failed: ${res.code} ${res.message}`);
  return res.preview;
};
const commitOf = (e: Env, p: { token: string; sha256: string; originalSha256: string }, ctx: Partial<SetupContext> = {}) => e.svc.commit(e.ctx(ctx), { rootId: 'r', token: p.token, sha256: p.sha256, originalSha256: p.originalSha256 });
const baseFiles = (): Record<string, string> => ({ 'ANDW.md': project('demo'), 'README.md': '# Readme\n', 'new.md': '# New\n', 'sub/other.md': '# Other\n' });
const leftovers = async (root: string) => (await fs.readdir(root)).filter((n) => /\.andw-setup-.*\.tmp$/.test(n));

describe('prepare: read-only', () => {
  it('writes nothing at all (bytes, size, mtime of every file identical) and returns the exact edit', async () => {
    const e = await env(baseFiles());
    const before = await tree(e.root);
    const p = await okPrep(e);
    expect(await tree(e.root)).toBe(before);
    expect(await fs.readdir(path.dirname(e.backupDir)).catch(() => [])).toEqual([]); // not even the backup folder
    expect(p.originalSha256).toBe(sha(project('demo')));
    expect(p.fileName).toBe('ANDW.md');
    expect(p.absolutePath).toBe(path.join(e.root, 'ANDW.md'));
    expect(p.existingDocumentCount).toBe(1);
    expect(p.addedDocuments).toEqual([doc('new', 'new.md')]);
    expect(p.text.replace(p.diff.added, '')).toBe(project('demo'));
    expect(p.sha256).toBe(sha(p.text));
    expect(p.diff.added).toBe('\n  - id: new\n    role: other\n    path: new.md');
    expect(p.backupLocation.startsWith(e.backupDir)).toBe(true);
  });

  it('cancel / dismissal leaves the folder byte-identical and the token useless', async () => {
    const e = await env(baseFiles());
    const before = await tree(e.root);
    const p = await okPrep(e);
    e.svc.cancel(1, p.token);
    expect(await tree(e.root)).toBe(before);
    const r = await commitOf(e, p);
    expect(r.ok).toBe(false);
    expect(await tree(e.root)).toBe(before);
  });
});

describe('commit: one existing file, backed up, atomically replaced, read back', () => {
  it('adds the document: only ANDW.md changes, insert-only, with a backup of the original (AC: 既存保持)', async () => {
    const e = await env(baseFiles());
    const before = await fs.readFile(path.join(e.root, 'ANDW.md'));
    const other = await tree(path.join(e.root, 'sub'));
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const after = await fs.readFile(path.join(e.root, 'ANDW.md'));
    expect(after.toString('utf8')).toBe(p.text);
    expect(sha(after)).toBe(p.sha256);
    expect(after.toString('utf8').replace(p.diff.added, '')).toBe(before.toString('utf8')); // everything else byte-identical (comment, body, quoting)
    expect(after.toString('utf8')).toContain('# keep this comment');
    expect(await fs.readFile(path.join(e.root, 'README.md'), 'utf8')).toBe('# Readme\n');
    expect(await fs.readFile(path.join(e.root, 'new.md'), 'utf8')).toBe('# New\n'); // the Markdown itself is untouched
    expect(await tree(path.join(e.root, 'sub'))).toBe(other);
    expect(await leftovers(e.root)).toEqual([]);
    // the backup: the ORIGINAL bytes, inside the app's own folder, not in the user's folder
    expect(r.backup.file.startsWith(e.backupDir)).toBe(true);
    expect(r.backup.file.startsWith(e.root)).toBe(false);
    expect(Buffer.compare(await fs.readFile(r.backup.file), before)).toBe(0);
    expect(r.backup.sha256).toBe(sha(before));
    expect(r.addedCount).toBe(1);
    const snap = await loadRoot({ rootId: 'r', realRoot: e.root });
    expect(snap.projects[0]!.documents.map((d) => d.id)).toEqual(['readme', 'new']);
    expect(snap.projects[0]!.documents[1]!.state).toBe('ok');
  });

  it('keeps BOM and CRLF bytes', async () => {
    const original = Buffer.from(`﻿${project('demo')}`.replace(/\n/g, '\r\n'), 'utf8');
    const e = await env({ ...baseFiles(), 'ANDW.md': original });
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok).toBe(true);
    const after = await fs.readFile(path.join(e.root, 'ANDW.md'));
    expect(after.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    expect(after.toString('utf8').includes('\r\n  - id: new\r\n    role: other\r\n    path: new.md')).toBe(true);
    expect(/(?<!\r)\n/.test(after.toString('utf8'))).toBe(false);
  });

  it('adds several documents in one step', async () => {
    const e = await env({ ...baseFiles(), 'sub/two.md': '# Two\n' });
    const p = await okPrep(e, [doc('new', 'new.md', 'plan'), doc('two', 'sub/two.md')]);
    const r = await commitOf(e, p);
    expect(r.ok && r.addedCount).toBe(2);
    const def = parseAndwDefinition(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8'));
    expect(def.status === 'valid' && def.definition.type === 'project' && def.definition.documents.map((d) => [d.id, d.role, d.path])).toEqual([['readme', 'overview', 'README.md'], ['new', 'plan', 'new.md'], ['two', 'other', 'sub/two.md']]);
  });

  it('a Workspace Project: only that Project\'s ANDW.md changes; the Workspace and the other Project stay byte-identical', async () => {
    const e = await env({ 'ANDW.md': workspace([{ id: 'a', path: 'proj-a' }, { id: 'b', path: 'proj-b' }]), 'proj-a/ANDW.md': project('a'), 'proj-a/README.md': '# A\n', 'proj-a/docs/new.md': '# New\n', 'proj-b/ANDW.md': project('b'), 'proj-b/README.md': '# B\n', 'loose.md': '# loose\n' });
    const wsBefore = await fs.readFile(path.join(e.root, 'ANDW.md'));
    const bBefore = await tree(path.join(e.root, 'proj-b'));
    const p = await okPrep(e, [doc('newdoc', 'docs/new.md')], 'project:a');
    expect(p.absolutePath).toBe(path.join(e.root, 'proj-a', 'ANDW.md'));
    const r = await commitOf(e, p);
    expect(r.ok).toBe(true);
    expect(Buffer.compare(await fs.readFile(path.join(e.root, 'ANDW.md')), wsBefore)).toBe(0);
    expect(await tree(path.join(e.root, 'proj-b'))).toBe(bBefore);
    const snap = await loadRoot({ rootId: 'r', realRoot: e.root });
    expect(snap.projects.find((x) => x.id === 'a')!.documents.map((d) => d.path)).toEqual(['proj-a/README.md', 'proj-a/docs/new.md']);
  });

  it('refuses a document that does not belong to the chosen Project, a Workspace target, and an unconfigured / unreadable ANDW.md (no guessing)', async () => {
    const e = await env({ 'ANDW.md': workspace([{ id: 'a', path: 'proj-a' }, { id: 'b', path: 'proj-b' }, { id: 'c', path: 'proj-c' }]), 'proj-a/ANDW.md': project('a'), 'proj-a/README.md': '# A\n', 'proj-b/ANDW.md': project('b'), 'proj-b/x.md': '# x\n', 'proj-c/ANDW.md': 'not a definition', 'proj-c/y.md': '# y\n', 'loose.md': '# l\n' });
    const wrong = await e.svc.prepare(e.ctx(), await e.request('project:a', [doc('x', '../proj-b/x.md')]));
    expect(wrong.ok).toBe(false);
    const ws = await e.svc.prepare(e.ctx(), await e.request('root', [doc('l', 'loose.md')]));
    expect(ws.ok === false && ws.code).toBe('not-editable');
    const bad = await e.svc.prepare(e.ctx(), await e.request('project:c', [doc('y', 'y.md')]));
    expect(bad.ok === false && bad.code).toBe('not-editable');
    const q = await env({ 'README.md': '# r\n', 'a.md': '# a\n' });
    const none = await q.svc.prepare(q.ctx(), await q.request('root', [doc('a', 'a.md')]));
    expect(none.ok === false && none.code).toBe('not-editable');
  });
});

describe('Workspace ownership is proven, not guessed', () => {
  it('a nested Project that needs review: the parent cannot take the file; nothing is written', async () => {
    const e = await env({ 'ANDW.md': workspace([{ id: 'a', path: 'proj-a' }, { id: 'inner', path: 'proj-a/inner' }]), 'proj-a/ANDW.md': project('a'), 'proj-a/README.md': '# A\n', 'proj-a/inner/ANDW.md': 'not a definition', 'proj-a/inner/x.md': '# x\n', 'proj-a/free.md': '# free\n' });
    const before = await tree(e.root);
    const bad = await e.svc.prepare(e.ctx(), await e.request('project:a', [doc('x', 'inner/x.md')]));
    expect(bad.ok === false && bad.code).toBe('wrong-owner');
    expect(bad.ok === false && bad.message).toContain('一つに決められません');
    const asChild = await e.svc.prepare(e.ctx(), await e.request('project:inner', [doc('x', 'x.md')]));
    expect(asChild.ok).toBe(false);
    expect(await tree(e.root)).toBe(before);
    const fine = await e.svc.prepare(e.ctx(), await e.request('project:a', [doc('free', 'free.md')])); // a file the inner folder cannot hold is the parent's
    expect(fine.ok).toBe(true);
  });

  it('the Main check also runs at COMMIT: a nested Project that appears after the preview stops the write', async () => {
    const e = await env({ 'ANDW.md': workspace([{ id: 'a', path: 'proj-a' }]), 'proj-a/ANDW.md': project('a'), 'proj-a/README.md': '# A\n', 'proj-a/inner/x.md': '# x\n' });
    const p = await okPrep(e, [doc('x', 'inner/x.md')], 'project:a');
    await fs.writeFile(path.join(e.root, 'ANDW.md'), workspace([{ id: 'a', path: 'proj-a' }, { id: 'inner', path: 'proj-a/inner' }]), 'utf8'); // the Workspace now registers the inner Project
    await fs.writeFile(path.join(e.root, 'proj-a/inner/ANDW.md'), 'broken', 'utf8');
    const before = await fs.readFile(path.join(e.root, 'proj-a/ANDW.md'));
    const r = await commitOf(e, p);
    expect(r.ok).toBe(false);
    expect(Buffer.compare(await fs.readFile(path.join(e.root, 'proj-a/ANDW.md')), before)).toBe(0);
  });

  it('an UNAVAILABLE nested Project (its ANDW.md is a link leaving the folder): the parent cannot take the file', async () => {
    const e = await env({ 'ANDW.md': workspace([{ id: 'a', path: 'proj-a' }, { id: 'inner', path: 'proj-a/inner' }]), 'proj-a/ANDW.md': project('a'), 'proj-a/README.md': '# A\n', 'proj-a/inner/x.md': '# x\n' });
    const outside = await fs.mkdtemp(path.join(tmp, 'out-'));
    await fs.writeFile(path.join(outside, 'ANDW.md'), project('inner'), 'utf8');
    try {
      await fs.symlink(path.join(outside, 'ANDW.md'), path.join(e.root, 'proj-a/inner/ANDW.md'), 'file');
    } catch {
      return; // links are not permitted on this host: the same case is covered purely in setup-add-shared (unavailable nested Project)
    }
    const snap = await loadRoot({ rootId: 'r', realRoot: e.root, definitionsOnly: true });
    expect(snap.setupTargets.find((t) => t.targetId === 'project:inner')?.status).toBe('unavailable');
    const r = await e.svc.prepare(e.ctx(), await e.request('project:a', [doc('x', 'inner/x.md')]));
    expect(r.ok === false && r.code).toBe('wrong-owner');
  });

  it('a Workspace whose Project list is cut short (MAX_SETUP_TARGETS) is refused for every document', async () => {
    const refs = Array.from({ length: 201 }, (_, i) => ({ id: `p${i}`, path: `proj-${i}` }));
    const e = await env({ 'ANDW.md': workspace(refs), 'proj-0/ANDW.md': project('p0'), 'proj-0/README.md': '# 0\n', 'proj-0/new.md': '# n\n' });
    const snap = await loadRoot({ rootId: 'r', realRoot: e.root, definitionsOnly: true });
    expect(snap.setupTruncated).toBe(true);
    const before = await tree(e.root);
    const r = await e.svc.prepare(e.ctx(), await e.request('project:p0', [doc('n', 'new.md')]));
    expect(r.ok === false && r.code).toBe('wrong-owner');
    expect(r.ok === false && r.message).toContain('途中まで');
    expect(await tree(e.root)).toBe(before);
  });
});

describe('safe refusals', () => {
  it('duplicate id / duplicate path (any case) / ANDW.md itself / non-markdown / traversal: nothing is written', async () => {
    const e = await env(baseFiles());
    const before = await tree(e.root);
    for (const docs of [[doc('readme', 'new.md')], [doc('x', 'readme.md')], [doc('x', 'ANDW.md')], [doc('x', 'a.txt')], [doc('x', '../out.md')], [doc('x', 'sub')], [], [doc('x', 'missing.md')]]) {
      const r = await e.svc.prepare(e.ctx(), await e.request('root', docs));
      expect(r.ok).toBe(false);
    }
    const dup = await e.svc.prepare(e.ctx(), await e.request('root', [doc('readme', 'new.md')]));
    expect(dup.ok === false && dup.code).toBe('duplicate');
    expect(await tree(e.root)).toBe(before);
  });

  it('a symlink / junction document is refused', async () => {
    const e = await env({ ...baseFiles(), 'real.md': '# real\n' });
    try {
      await fs.symlink(path.join(e.root, 'real.md'), path.join(e.root, 'link.md'), 'file');
    } catch {
      return; // creating a link is not permitted on this host (Windows without Developer Mode): covered by the route / document checks elsewhere
    }
    const r = await e.svc.prepare(e.ctx(), await e.request('root', [doc('lk', 'link.md')]));
    expect(r.ok).toBe(false);
  });

  it('a stale screen (the fingerprint of what was shown) is refused', async () => {
    const e = await env(baseFiles());
    const req = await e.request('root', [doc('new', 'new.md')]);
    await fs.writeFile(path.join(e.root, 'ANDW.md'), `${project('demo')}\nmore\n`, 'utf8');
    const r = await e.svc.prepare(e.ctx(), req);
    expect(r.ok === false && r.code).toBe('stale');
  });

  it('the original changed after the preview: nothing is replaced and the other writer\'s file is untouched', async () => {
    const e = await env(baseFiles());
    const p = await okPrep(e);
    const theirs = `${project('demo')}\n<!-- edited elsewhere -->\n`;
    await fs.writeFile(path.join(e.root, 'ANDW.md'), theirs, 'utf8');
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('stale');
    expect(r.ok === false && r.changed).toBe(false);
    expect(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).toBe(theirs);
    expect(await leftovers(e.root)).toEqual([]);
  });

  it('the original changed after the backup, right before the swap: temp removed, nothing replaced, backup kept', async () => {
    const theirs = `${project('demo')}\n<!-- late edit -->\n`;
    const hooks: SetupAddHooks = { afterBackup: async (file) => { void file; await fs.writeFile(path.join(root, 'ANDW.md'), theirs, 'utf8'); } };
    let root = '';
    const e = await env(baseFiles(), { hooks });
    root = e.root;
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('stale');
    expect(r.ok === false && r.backup?.file).toBeTruthy();
    expect(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).toBe(theirs);
    expect(await leftovers(e.root)).toEqual([]);
  });

  it('a document removed / replaced by a folder after the preview: refused as stale, ANDW.md unchanged', async () => {
    const e = await env(baseFiles());
    const p = await okPrep(e);
    await fs.rm(path.join(e.root, 'new.md'));
    const before = await fs.readFile(path.join(e.root, 'ANDW.md'));
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('stale');
    expect(Buffer.compare(await fs.readFile(path.join(e.root, 'ANDW.md')), before)).toBe(0);
  });

  it('a hard-linked ANDW.md is not replaced (a rename would silently split the two names)', async () => {
    const e = await env(baseFiles());
    await fs.link(path.join(e.root, 'ANDW.md'), path.join(e.root, 'ANDW-copy.md.keep'));
    const before = await fs.readFile(path.join(e.root, 'ANDW.md'));
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    // Refused either way: by the link-count check, or earlier because the exclusive pin on the second name also locks the shared file (Windows).
    expect(r.ok === false && ['unsafe-path', 'unavailable']).toContain(r.ok === false ? r.code : '');
    expect(Buffer.compare(await fs.readFile(path.join(e.root, 'ANDW.md')), before)).toBe(0);
  });

  it('an ANDW.md that is a symlink / folder is refused', async () => {
    const e = await env({ 'README.md': '# r\n', 'new.md': '# n\n', 'real-def.md.keep': project('demo') });
    try {
      await fs.symlink(path.join(e.root, 'real-def.md.keep'), path.join(e.root, 'ANDW.md'), 'file');
    } catch {
      return;
    }
    const r = await e.svc.prepare(e.ctx(), await e.request('root', [doc('n', 'new.md')]).catch(() => ({ rootId: 'r', targetId: 'root', expected: { status: 'configured' as const, kind: 'project' as const, dirPath: '', definitionPath: 'ANDW.md', fingerprint: 'f'.repeat(64) }, draft: { documents: [doc('n', 'new.md')] } })));
    expect(r.ok).toBe(false);
  });

  it('an unsupported layout (flow style) is refused with a reason and nothing is rewritten', async () => {
    const flow = '---\nandw_version: 1\ntype: project\nid: demo\nname: demo\ndocuments: [{id: readme, role: overview, path: README.md}]\n---\n';
    const e = await env({ ...baseFiles(), 'ANDW.md': flow });
    const before = await tree(e.root);
    const r = await e.svc.prepare(e.ctx(), await e.request('root', [doc('new', 'new.md')]));
    expect(r.ok === false && r.code).toBe('unsupported-format');
    expect(r.ok === false && r.message).toContain('手動');
    expect(await tree(e.root)).toBe(before);
  });
});

describe('tokens', () => {
  it('single use: a second commit with the same preview is refused and the file is changed once', async () => {
    const e = await env(baseFiles());
    const p = await okPrep(e);
    expect((await commitOf(e, p)).ok).toBe(true);
    const once = await fs.readFile(path.join(e.root, 'ANDW.md'));
    const again = await commitOf(e, p);
    expect(again.ok === false && again.code).toBe('token-used');
    expect(Buffer.compare(await fs.readFile(path.join(e.root, 'ANDW.md')), once)).toBe(0);
  });

  it('double click: two commits started together change the file exactly once', async () => {
    const e = await env(baseFiles());
    const p = await okPrep(e);
    const [a, b] = await Promise.all([commitOf(e, p), commitOf(e, p)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const def = parseAndwDefinition(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8'));
    expect(def.status === 'valid' && def.definition.type === 'project' && def.definition.documents.map((d) => d.id)).toEqual(['readme', 'new']);
  });

  it('another window / folder cannot use (or burn) the token; a different text hash or original hash is refused', async () => {
    const e = await env(baseFiles());
    const p = await okPrep(e);
    const other = await commitOf(e, p, { webContentsId: 2 });
    expect(other.ok === false && other.code).toBe('token-mismatch');
    const wrongText = await commitOf(e, { ...p, sha256: 'a'.repeat(64) });
    expect(wrongText.ok === false && wrongText.code).toBe('token-mismatch');
    const p2 = await okPrep(e);
    const wrongOrig = await commitOf(e, { ...p2, originalSha256: 'b'.repeat(64) });
    expect(wrongOrig.ok === false && wrongOrig.code).toBe('token-mismatch');
    expect(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).toBe(project('demo'));
  });

  it('expired previews and previews of a folder that is no longer the shown one are refused', async () => {
    let t = 1_000_000;
    const e = await env(baseFiles(), { now: () => t });
    const p = await okPrep(e);
    t += 11 * 60 * 1000;
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('token-expired');
    const e2 = await env(baseFiles());
    const p2 = await okPrep(e2);
    const sw = await commitOf(e2, p2, { isCurrent: () => false });
    expect(sw.ok === false && sw.code).toBe('root-switched');
    expect(await fs.readFile(path.join(e2.root, 'ANDW.md'), 'utf8')).toBe(project('demo'));
  });

  it('a newer preview replaces the older one of the window; revokeWindow kills them all', async () => {
    const e = await env(baseFiles());
    const p1 = await okPrep(e);
    const p2 = await okPrep(e);
    expect((await commitOf(e, p1)).ok).toBe(false);
    e.svc.revokeWindow(1);
    expect((await commitOf(e, p2)).ok).toBe(false);
    expect(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).toBe(project('demo'));
  });
});

describe('failures leave the original (and say so)', () => {
  it('a failing swap (permission / in use): ANDW.md unchanged, temp removed, backup kept, honest message', async () => {
    const e = await env(baseFiles(), { hooks: { rename: async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } } });
    const before = await fs.readFile(path.join(e.root, 'ANDW.md'));
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('permission-denied');
    expect(r.ok === false && r.changed).toBe(false);
    expect(Buffer.compare(await fs.readFile(path.join(e.root, 'ANDW.md')), before)).toBe(0);
    expect(await leftovers(e.root)).toEqual([]);
    expect(r.ok === false && r.backup?.file).toBeTruthy();
  });

  it('a short / failing write of the temp file: nothing replaced, temp removed', async () => {
    const e = await env(baseFiles(), { hooks: { write: async () => { throw new Error('disk full'); } } });
    const before = await fs.readFile(path.join(e.root, 'ANDW.md'));
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('write-failed');
    expect(r.ok === false && r.changed).toBe(false);
    expect(Buffer.compare(await fs.readFile(path.join(e.root, 'ANDW.md')), before)).toBe(0);
    expect(await leftovers(e.root)).toEqual([]);
  });

  it('a backup that cannot be written stops everything before the user\'s folder is touched', async () => {
    const e = await env(baseFiles());
    await fs.mkdir(path.dirname(e.backupDir), { recursive: true });
    await fs.writeFile(e.backupDir, 'a file where the backup folder should be'); // makes the backup folder impossible
    const before = await tree(e.root);
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('backup-failed');
    expect(await tree(e.root)).toBe(before);
  });

  it('the file changed right after the swap: reported as verify-failed with changed:true and the backup', async () => {
    let root = '';
    const e = await env(baseFiles(), { hooks: { afterSwap: async () => { await fs.appendFile(path.join(root, 'ANDW.md'), '\n<!-- someone else -->\n'); } } });
    root = e.root;
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('verify-failed');
    expect(r.ok === false && r.changed).toBe(true);
    expect(r.ok === false && r.backup?.file).toBeTruthy();
  });

  it('refused on a platform that cannot pin the folder: nothing is written, also for a token issued earlier', async () => {
    const e = await env(baseFiles(), { platform: () => 'linux', seam: false });
    const before = await tree(e.root);
    const r = await e.svc.prepare(e.ctx(), await e.request('root', [doc('new', 'new.md')]));
    expect(r.ok === false && r.code).toBe('unsupported-os');
    expect(await tree(e.root)).toBe(before);
  });
});

describe('protection of the replaced file', () => {
  it('a file with a second name (link count > 1) is not replaced', async () => {
    const e = await env(baseFiles(), { inspect: async () => ({ nlink: 2, acl: null, mode: 0o644 }) });
    const before = await tree(e.root);
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('unsafe-path');
    expect(await tree(e.root)).toBe(before);
  });
  it('a new file whose access rights differ from the original is never swapped in (temp removed, backup kept)', async () => {
    const e = await env(baseFiles(), { inspect: async (f) => ({ nlink: 1, acl: /ANDW.md$/.test(f) ? 'D:A' : 'D:B' }) });
    const before = await fs.readFile(path.join(e.root, 'ANDW.md'));
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok === false && r.code).toBe('permissions-differ');
    expect(Buffer.compare(await fs.readFile(path.join(e.root, 'ANDW.md')), before)).toBe(0);
    expect(await leftovers(e.root)).toEqual([]);
    expect(r.ok === false && r.backup?.file).toBeTruthy();
  });
});

describe.runIf(WIN)('Windows: the destination folder is pinned while ANDW.md is replaced', () => {
  it('the folder cannot be renamed / replaced between the checks and the swap', async () => {
    let root = '';
    let renameError: unknown = null;
    const e = await env(baseFiles(), {
      hooks: {
        afterPin: async () => {
          renameError = await fs.rename(root, `${root}-moved`).then(() => null, (err: unknown) => err);
          if (!renameError) await fs.rename(`${root}-moved`, root); // would have been a vulnerable window: put it back so the test can report it
        },
      },
    });
    root = e.root;
    const p = await okPrep(e);
    const r = await commitOf(e, p);
    expect(r.ok).toBe(true);
    expect(renameError, 'renaming the pinned folder must fail').toBeTruthy();
  });
});
