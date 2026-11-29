/**
 * Creating a NEW ANDW.md. Real files in temp folders only (never a user's project).
 * Platform notes: the pin tests run on Windows (exclusive directory handle); the others run everywhere (ubuntu CI included).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRoot } from '../../src/main/load-root';
import { SetupCreationService, type SetupContext, type SetupHooks } from '../../src/main/setup-create';
import { parseAndwDefinition } from '../../src/shared/andw-definition';
import type { SetupDraft } from '../../src/shared/setup-create';
import type { SetupPrepareRequest } from '../../src/shared/ipc';

const WIN = process.platform === 'win32';
const project = (id: string, name = id) => `---\nandw_version: 1\ntype: project\nid: ${id}\nname: ${name}\ndocuments:\n  - id: readme\n    role: overview\n    path: README.md\n---\n\n# ${name}\n`;
const workspace = (name: string, projects: { id: string; path: string }[]) => `---\nandw_version: 1\ntype: workspace\nname: ${name}\nprojects:\n${projects.map((p) => `  - id: ${p.id}\n    path: ${p.path}`).join('\n')}\n---\n\n# ${name}\n`;

let tmp: string;
let counter = 0;
const nextToken = () => (++counter).toString().padStart(43, 'T').replace(/[^A-Za-z0-9_-]/g, 'T');
beforeAll(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup02-')));
});
afterAll(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

async function mk(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(tmp, 'r-'));
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text, 'utf8');
  }
  return fs.realpath(root);
}
async function snapshotTree(root: string): Promise<string> {
  const out: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const e of (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) out.push(`L ${path.relative(root, p)}`);
      else if (e.isDirectory()) { out.push(`D ${path.relative(root, p)}`); await walk(p); }
      else { const st = await fs.stat(p); out.push(`F ${path.relative(root, p)} ${st.size} ${st.mtimeMs} ${createHash('sha256').update(await fs.readFile(p)).digest('hex')}`); }
    }
  };
  await walk(root);
  return out.join('\n');
}
const names = async (root: string): Promise<string[]> => (await snapshotTree(root)).split('\n').filter(Boolean).map((l) => l.split(' ')[1] ?? '');

interface Env {
  root: string;
  svc: SetupCreationService;
  ctx(over?: Partial<SetupContext>): SetupContext;
  /** current-state fingerprint source (what the screen would have shown) */
  request(targetId: string, draft: SetupDraft, over?: Partial<SetupPrepareRequest>): Promise<SetupPrepareRequest>;
}
async function env(files: Record<string, string>, opts: { hooks?: SetupHooks; now?: () => number; unsafeUnpinnedForTests?: boolean } = {}): Promise<Env> {
  const root = await mk(files);
  const svc = new SetupCreationService({ token: nextToken, pinRetryDelayMs: 5, ...(WIN ? {} : { unsafeUnpinnedForTests: true }), ...opts }) // non-Windows hosts are refused in production: the seam is for this test file only;
  const ctx = (over: Partial<SetupContext> = {}): SetupContext => ({ webContentsId: 1, rootId: 'r', realRoot: root, isCurrent: () => true, ...over });
  const request = async (targetId: string, draft: SetupDraft, over: Partial<SetupPrepareRequest> = {}): Promise<SetupPrepareRequest> => {
    const t = (await loadRoot({ rootId: 'r', realRoot: root, definitionsOnly: true })).setupTargets.find((x) => x.targetId === targetId);
    if (!t) throw new Error('no such target ' + targetId);
    return { rootId: 'r', targetId, expected: { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint }, draft, ...over };
  };
  return { root, svc, ctx, request };
}
const projDraft = (over: Partial<SetupDraft> = {}): SetupDraft => ({ kind: 'project', name: 'Demo', id: 'demo', documents: [], ...over });
const okPrep = async (e: Env, draft: SetupDraft = projDraft(), targetId = 'root', ctx: Partial<SetupContext> = {}) => {
  const res = await e.svc.prepare(e.ctx(ctx), await e.request(targetId, draft));
  if (!res.ok) throw new Error(`prepare failed: ${res.code} ${res.message}`);
  return res.preview;
};

describe('prepare: read-only preview', () => {
  it('writes nothing, and returns the real destination, the full text and a one-time token', async () => {
    const e = await env({ 'README.md': '# R\n', 'docs/a.md': '# A\n' });
    const before = await snapshotTree(e.root);
    const p = await okPrep(e, projDraft({ documents: [{ id: 'readme', role: 'other', path: 'README.md' }] }));
    expect(await snapshotTree(e.root)).toBe(before);
    expect(p.absolutePath).toBe(path.join(e.root, 'ANDW.md'));
    expect(p.fileName).toBe('ANDW.md');
    expect(parseAndwDefinition(p.text).status).toBe('valid');
    expect(p.sha256).toBe(createHash('sha256').update(Buffer.from(p.text, 'utf8')).digest('hex'));
    expect(p.byteLength).toBe(Buffer.byteLength(p.text, 'utf8'));
    expect(p.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(e.svc.liveCount).toBe(1);
  });

  it('a newer preview of the same window replaces the older one', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const a = await okPrep(e);
    const b = await okPrep(e, projDraft({ name: 'Other' }));
    expect(e.svc.liveCount).toBe(1);
    expect((await e.svc.commit(e.ctx(), { rootId: 'r', token: a.token, sha256: a.sha256 })).ok).toBe(false);
    expect((await e.svc.commit(e.ctx(), { rootId: 'r', token: b.token, sha256: b.sha256 })).ok).toBe(true);
  });

  it.each([
    ['bad project id (not converted)', projDraft({ id: 'Bad_ID' }), 'invalid-definition'],
    ['empty name', projDraft({ name: '' }), 'invalid-definition'],
    ['name with a newline', projDraft({ name: 'a\nb' }), 'invalid-definition'],
    ['name with surrounding space (not trimmed)', projDraft({ name: ' a ' }), 'invalid-definition'],
    ['duplicate document ids', projDraft({ documents: [{ id: 'a', role: 'other', path: 'README.md' }, { id: 'a', role: 'other', path: 'docs/a.md' }] }), 'invalid-document'],
    ['duplicate paths (case-insensitive)', projDraft({ documents: [{ id: 'a', role: 'other', path: 'README.md' }, { id: 'b', role: 'other', path: 'readme.md' }] }), 'invalid-document'],
    ['parent segment', projDraft({ documents: [{ id: 'a', role: 'other', path: '../x.md' }] }), 'invalid-document'],
    ['absolute path', projDraft({ documents: [{ id: 'a', role: 'other', path: '/etc/x.md' }] }), 'invalid-document'],
    ['drive path', projDraft({ documents: [{ id: 'a', role: 'other', path: 'C:/x.md' }] }), 'invalid-document'],
    ['backslash path', projDraft({ documents: [{ id: 'a', role: 'other', path: 'docs\\a.md' }] }), 'invalid-document'],
    ['URL', projDraft({ documents: [{ id: 'a', role: 'other', path: 'https://example.com/a.md' }] }), 'invalid-document'],
    ['glob', projDraft({ documents: [{ id: 'a', role: 'other', path: 'docs/*.md' }] }), 'invalid-document'],
    ['non-normalized path (./)', projDraft({ documents: [{ id: 'a', role: 'other', path: './README.md' }] }), 'invalid-document'],
    ['a directory / non-md', projDraft({ documents: [{ id: 'a', role: 'other', path: 'docs' }] }), 'invalid-document'],
    ['a .docx', projDraft({ documents: [{ id: 'a', role: 'other', path: 'spec.docx' }] }), 'invalid-document'],
    ['ANDW.md itself', projDraft({ documents: [{ id: 'a', role: 'other', path: 'ANDW.md' }] }), 'invalid-document'],
    ['Windows reserved name', projDraft({ documents: [{ id: 'a', role: 'other', path: 'docs/CON.md' }] }), 'invalid-document'],
    ['unknown role', projDraft({ documents: [{ id: 'a', role: 'boss' as 'other', path: 'README.md' }] }), 'invalid-document'],
    ['workspace with documents', { kind: 'workspace', name: 'W', documents: [{ id: 'a', role: 'other', path: 'README.md' }] } as SetupDraft, 'invalid-document'],
    ['workspace with an id', { kind: 'workspace', name: 'W', id: 'w', documents: [] } as SetupDraft, 'invalid-definition'],
    ['unknown key', { kind: 'project', name: 'D', id: 'd', documents: [], extra: 1 } as unknown as SetupDraft, 'invalid-definition'],
  ])('refuses at the preview, writing nothing: %s', async (_n, draft, code) => {
    const e = await env({ 'README.md': '# R\n', 'docs/a.md': '# A\n' });
    const before = await snapshotTree(e.root);
    const res = await e.svc.prepare(e.ctx(), await e.request('root', draft));
    expect(res).toMatchObject({ ok: false, code });
    expect(await snapshotTree(e.root)).toBe(before);
    expect(e.svc.liveCount).toBe(0);
  });

  it('refuses a registered document that does not exist, is a directory, or is reached through a link', async () => {
    const e = await env({ 'README.md': '# R\n', 'docs/a.md': '# A\n' });
    const outside = await mk({ 'secret.md': '# S\n' });
    await fs.symlink(outside, path.join(e.root, 'linked'), 'junction');
    for (const p of ['nope.md', 'docs.md', 'linked/secret.md']) {
      const res = await e.svc.prepare(e.ctx(), await e.request('root', projDraft({ documents: [{ id: 'a', role: 'other', path: p }] })));
      expect(res, p).toMatchObject({ ok: false, code: 'invalid-document' });
    }
    await fs.mkdir(path.join(e.root, 'dir.md'));
    expect(await e.svc.prepare(e.ctx(), await e.request('root', projDraft({ documents: [{ id: 'a', role: 'other', path: 'dir.md' }] })))).toMatchObject({ ok: false, code: 'invalid-document' });
  });

  it('refuses a stale screen (the definition state changed after it was shown)', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const req = await e.request('root', projDraft());
    await fs.writeFile(path.join(e.root, 'ANDW.md'), project('someone-else'), 'utf8');
    expect(await e.svc.prepare(e.ctx(), req)).toMatchObject({ ok: false, code: 'exists' });
    const e2 = await env({ 'README.md': '# R\n' });
    const req2 = await e2.request('root', projDraft());
    expect(await e2.svc.prepare(e2.ctx(), { ...req2, expected: { ...req2.expected, fingerprint: 'f'.repeat(64) } })).toMatchObject({ ok: false, code: 'stale' });
  });

  it('refuses forged requests: unknown root, bad target id, missing expectation, junk', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const req = await e.request('root', projDraft());
    expect(await e.svc.prepare(e.ctx({ realRoot: undefined }), req)).toMatchObject({ ok: false, code: 'unknown-root' });
    expect(await e.svc.prepare(e.ctx(), { ...req, targetId: '../../etc' })).toMatchObject({ ok: false, code: 'invalid-request' });
    expect(await e.svc.prepare(e.ctx(), { ...req, targetId: 'C:\\Windows' })).toMatchObject({ ok: false, code: 'invalid-request' });
    expect(await e.svc.prepare(e.ctx(), { ...req, expected: undefined })).toMatchObject({ ok: false, code: 'invalid-request' });
    expect(await e.svc.prepare(e.ctx(), null)).toMatchObject({ ok: false, code: 'invalid-request' });
    expect(await e.svc.prepare(e.ctx({ isCurrent: () => false }), req)).toMatchObject({ ok: false, code: 'root-switched' });
    // an absolute path / file name / file text smuggled in as extra fields is simply not read (the draft is strict)
    expect(await e.svc.prepare(e.ctx(), { ...req, draft: { ...projDraft(), path: 'C:\\evil\\ANDW.md', content: 'x' } })).toMatchObject({ ok: false, code: 'invalid-definition' });
  });
});

describe('existing ANDW.md is never overwritten', () => {
  it.each([
    ['valid', project('old')],
    ['broken YAML', '---\n[[[ broken\n---\n'],
    ['empty', ''],
    ['plain text', 'hello'],
  ])('%s file: refused at the preview, bytes unchanged', async (_n, content) => {
    const e = await env({ 'ANDW.md': content, 'README.md': '# R\n' });
    const before = await snapshotTree(e.root);
    const t = (await loadRoot({ rootId: 'r', realRoot: e.root, definitionsOnly: true })).setupTargets[0]!;
    const res = await e.svc.prepare(e.ctx(), { rootId: 'r', targetId: 'root', expected: { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint }, draft: projDraft() });
    expect(res).toMatchObject({ ok: false, code: 'exists' });
    expect(await snapshotTree(e.root)).toBe(before);
  });

  it('a DIRECTORY named ANDW.md (which the definition reader treats as absent) is refused too', async () => {
    const e = await env({ 'ANDW.md/keep.txt': 'x', 'README.md': '# R\n' });
    const before = await snapshotTree(e.root);
    expect(await e.svc.prepare(e.ctx(), await e.request('root', projDraft()))).toMatchObject({ ok: false, code: 'exists' });
    expect(await snapshotTree(e.root)).toBe(before);
  });

  it('a (dangling) link named ANDW.md is refused', async () => {
    const e = await env({ 'README.md': '# R\n' });
    await fs.symlink(path.join(tmp, 'does-not-exist.md'), path.join(e.root, 'ANDW.md'), 'file').catch(() => undefined);
    if (!(await fs.lstat(path.join(e.root, 'ANDW.md')).catch(() => null))) return; // this OS / account cannot create a file symlink: nothing to test
    const before = await snapshotTree(e.root);
    expect(await e.svc.prepare(e.ctx(), await e.request('root', projDraft()))).toMatchObject({ ok: false, code: 'exists' });
    expect(await snapshotTree(e.root)).toBe(before);
  });

  it('created by someone else between the preview and the commit: refused, theirs is untouched', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const p = await okPrep(e);
    await fs.writeFile(path.join(e.root, 'ANDW.md'), 'THEIRS', 'utf8');
    const before = await snapshotTree(e.root);
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect(res).toMatchObject({ ok: false, code: 'exists' });
    expect(await snapshotTree(e.root)).toBe(before);
    expect(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).toBe('THEIRS');
  });

  it('created in the very window between the last check and the open: exclusive creation still refuses', async () => {
    let root = '';
    const hooks: SetupHooks = { beforeCreate: async () => { await fs.writeFile(path.join(root, 'ANDW.md'), 'RACER', 'utf8'); } };
    const e = await env({ 'README.md': '# R\n' }, { hooks });
    root = e.root;
    const p = await okPrep(e);
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect(res).toMatchObject({ ok: false, code: 'exists' });
    expect(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).toBe('RACER');
  });
});

describe('commit: the one new file', () => {
  it('creates exactly ANDW.md; every existing file is byte-for-byte, size and mtime unchanged; the folder becomes configured', async () => {
    const e = await env({ 'README.md': '# R\n', 'docs/日本語 ファイル.md': '# J\n', 'docs/a.md': '# A\n' });
    const before = await snapshotTree(e.root);
    const draft = projDraft({ name: 'デモ: プロジェクト', documents: [{ id: 'readme', role: 'other', path: 'README.md' }, { id: 'jp', role: 'design', path: 'docs/日本語 ファイル.md' }] });
    const p = await okPrep(e, draft);
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect(res).toMatchObject({ ok: true, path: path.join(e.root, 'ANDW.md'), size: p.byteLength, kind: 'project' });
    const after = await snapshotTree(e.root);
    const added = after.split('\n').filter((l) => !before.split('\n').includes(l));
    expect(added.length).toBe(1);
    expect(added[0]).toMatch(/^F ANDW\.md /);
    for (const line of before.split('\n')) expect(after.split('\n')).toContain(line); // nothing existing changed (content, size, mtime)
    const bytes = await fs.readFile(path.join(e.root, 'ANDW.md'));
    expect(bytes.toString('utf8')).toBe(p.text);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(p.sha256);
    const parsed = parseAndwDefinition(bytes.toString('utf8'));
    expect(parsed.status).toBe('valid');
    expect(parsed.status === 'valid' && parsed.definition.type === 'project' && parsed.definition.documents.map((d) => d.path)).toEqual(['README.md', 'docs/日本語 ファイル.md']);
    const snap = await loadRoot({ rootId: 'r', realRoot: e.root });
    expect(snap.kind).toBe('project');
    expect(snap.setupTargets[0]?.status).toBe('configured');
    expect(snap.projects[0]?.documents.every((d) => d.state === 'ok')).toBe(true);
    expect(e.svc.liveCount).toBe(0);
  });

  it('creates a Workspace with projects: [] and no documents', async () => {
    const e = await env({ 'a/README.md': '# A\n' });
    const p = await okPrep(e, { kind: 'workspace', name: 'WS', documents: [] });
    expect(p.text).toContain('projects: []');
    expect(p.text).not.toContain('documents');
    expect((await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).ok).toBe(true);
    expect((await loadRoot({ rootId: 'r', realRoot: e.root })).kind).toBe('workspace');
  });

  it('writes no other file: no temp / backup / lock files remain (AC "1 file only")', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const p = await okPrep(e);
    await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect((await names(e.root)).sort()).toEqual(['ANDW.md', 'README.md']);
  });

  it('cancel: the token is dead, nothing is written', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const before = await snapshotTree(e.root);
    const p = await okPrep(e);
    e.svc.cancel(1, p.token);
    expect(await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'token-invalid' });
    expect(await snapshotTree(e.root)).toBe(before);
  });
});

describe('token discipline', () => {
  it('single use: a second commit with the same token is refused (token-used)', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const p = await okPrep(e);
    const [a, b] = await Promise.all([e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 }), e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })]);
    expect([a.ok, b.ok].filter(Boolean).length).toBe(1);
    const loser = a.ok ? b : a;
    expect(loser).toMatchObject({ ok: false });
    expect(['token-used', 'token-invalid']).toContain(!loser.ok && loser.code);
    expect(await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'token-used' });
  });

  it('a failed attempt also consumes the token (a new preview is needed)', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const p = await okPrep(e);
    expect(await e.svc.commit(e.ctx({ isCurrent: () => false }), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'root-switched' });
    expect(await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'token-used' });
    expect(await names(e.root)).toEqual(['README.md']);
  });

  it('expires (AC: token expiry)', async () => {
    let t = 1_000_000;
    const e = await env({ 'README.md': '# R\n' }, { now: () => t });
    const p = await okPrep(e);
    t += 10 * 60 * 1000 + 1;
    expect(await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'token-expired' });
    expect(await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'token-expired' });
    expect(await names(e.root)).toEqual(['README.md']);
  });

  it('another window cannot use it (and cannot burn it)', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const p = await okPrep(e);
    expect(await e.svc.commit(e.ctx({ webContentsId: 2 }), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'token-mismatch' });
    expect(await names(e.root)).toEqual(['README.md']);
    expect((await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).ok).toBe(true);
  });

  it('another folder / forged rootId cannot use it', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const other = await mk({ 'x.md': '# X\n' });
    const p = await okPrep(e);
    expect(await e.svc.commit(e.ctx({ rootId: 'r2', realRoot: other }), { rootId: 'r2', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'token-mismatch' });
    expect(await names(other)).toEqual(['x.md']);
    expect(await names(e.root)).toEqual(['README.md']);
  });

  it('folder A preview, switch to folder B (revoke), A token refused', async () => {
    const a = await env({ 'README.md': '# R\n' });
    const p = await okPrep(a);
    a.svc.revokeWindow(1); // what openFolder does
    expect(await a.svc.commit(a.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false });
    expect(await names(a.root)).toEqual(['README.md']);
    const p2 = await okPrep(a);
    expect(await a.svc.commit(a.ctx({ isCurrent: () => false }), { rootId: 'r', token: p2.token, sha256: p2.sha256 })).toMatchObject({ ok: false, code: 'root-switched' });
    expect(await names(a.root)).toEqual(['README.md']);
  });

  it('a different text hash than the one held for the token is refused (what was shown must be what is written)', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const p = await okPrep(e);
    expect(await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: 'a'.repeat(64) })).toMatchObject({ ok: false, code: 'token-mismatch' });
    expect(await names(e.root)).toEqual(['README.md']);
  });

  it('forged / malformed tokens and hashes', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const p = await okPrep(e);
    for (const token of ['', 'x', '../../etc/passwd', 'A'.repeat(43), p.token.slice(1), 42 as unknown as string]) {
      const res = await e.svc.commit(e.ctx(), { rootId: 'r', token, sha256: p.sha256 });
      expect(res.ok).toBe(false);
    }
    expect(await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: 'nothex' })).toMatchObject({ ok: false, code: 'invalid-request' });
    expect(await e.svc.commit(e.ctx(), 'junk')).toMatchObject({ ok: false, code: 'invalid-request' });
    expect(await names(e.root)).toEqual(['README.md']);
  });

  it('the state changed after the preview (the same id but a different definition state): refused', async () => {
    const ws = workspace('W', [{ id: 'foo', path: 'foo' }]);
    const e = await env({ 'ANDW.md': ws, 'foo/README.md': '# F\n' });
    const p = await okPrep(e, projDraft({ id: 'foo', name: 'Foo' }), 'project:foo');
    // the Workspace is edited: same Project id, but it now points to another folder
    await fs.mkdir(path.join(e.root, 'bar'));
    await fs.writeFile(path.join(e.root, 'ANDW.md'), workspace('W', [{ id: 'foo', path: 'bar' }]), 'utf8');
    expect(await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'stale' });
    expect(await names(path.join(e.root, 'foo'))).toEqual(['README.md']);
    expect(await names(path.join(e.root, 'bar'))).toEqual([]);
  });

  it('a registered document disappears after the preview: refused', async () => {
    const e = await env({ 'README.md': '# R\n', 'a.md': '# A\n' });
    const p = await okPrep(e, projDraft({ documents: [{ id: 'a', role: 'other', path: 'a.md' }] }));
    await fs.rm(path.join(e.root, 'a.md'));
    expect(await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).toMatchObject({ ok: false, code: 'stale' });
    expect(await names(e.root)).toEqual(['README.md']);
  });
});

describe('Workspace children', () => {
  it('only a registered, unconfigured child can be created; kind and id are fixed; it is written into THAT folder', async () => {
    const e = await env({ 'ANDW.md': workspace('W', [{ id: 'foo', path: 'apps/foo' }, { id: 'ready', path: 'apps/ready' }]), 'apps/foo/README.md': '# F\n', 'apps/ready/ANDW.md': project('ready'), 'apps/ready/README.md': '# R\n', 'apps/unregistered/README.md': '# U\n' });
    expect(await e.svc.prepare(e.ctx(), await e.request('project:foo', { kind: 'workspace', name: 'x', documents: [] }))).toMatchObject({ ok: false, code: 'invalid-definition', pointer: 'kind' });
    expect(await e.svc.prepare(e.ctx(), await e.request('project:foo', projDraft({ id: 'other' })))).toMatchObject({ ok: false, code: 'invalid-definition', pointer: 'id' });
    expect(await e.svc.prepare(e.ctx(), await e.request('project:ready', projDraft({ id: 'ready' })))).toMatchObject({ ok: false, code: 'exists' });
    expect(await e.svc.prepare(e.ctx(), await e.request('root', projDraft()))).toMatchObject({ ok: false, code: 'exists' });
    await expect(e.request('project:unregistered', projDraft())).rejects.toThrow(); // not a target at all
    const forged = { rootId: 'r', targetId: 'project:unregistered', expected: { status: 'unconfigured' as const, kind: 'project' as const, dirPath: 'apps/unregistered', definitionPath: 'apps/unregistered/ANDW.md', fingerprint: 'a'.repeat(64) }, draft: projDraft({ id: 'unregistered' }) };
    expect(await e.svc.prepare(e.ctx(), forged)).toMatchObject({ ok: false, code: 'target-not-found' });

    const p = await okPrep(e, projDraft({ id: 'foo', name: 'Foo', documents: [{ id: 'readme', role: 'other', path: 'README.md' }] }), 'project:foo');
    expect(p.absolutePath).toBe(path.join(e.root, 'apps', 'foo', 'ANDW.md'));
    expect((await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).ok).toBe(true);
    expect(await names(path.join(e.root, 'apps', 'unregistered'))).toEqual(['README.md']);
    const snap = await loadRoot({ rootId: 'r', realRoot: e.root });
    expect(snap.kind).toBe('workspace');
    expect(snap.setupTargets.find((t) => t.targetId === 'project:foo')?.status).toBe('configured');
    expect(snap.projects.find((x) => x.id === 'foo')?.documents[0]?.path).toBe('apps/foo/README.md');
  });
});

describe('numeric-looking ids', () => {
  it('a Workspace child registered with a quoted numeric id can be created; the new file keeps the id as a string', async () => {
    const e = await env({ 'ANDW.md': '---\nandw_version: 1\ntype: workspace\nname: W\nprojects:\n  - id: "123"\n    path: p\n---\n', 'p/README.md': '# P\n' });
    const p = await okPrep(e, projDraft({ id: '123', name: 'Num', documents: [{ id: '2024', role: 'other', path: 'README.md' }] }), 'project:123');
    expect(p.text).toContain('id: "123"');
    expect((await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 })).ok).toBe(true);
    const snap = await loadRoot({ rootId: 'r', realRoot: e.root });
    expect(snap.setupTargets.find((t) => t.targetId === 'project:123')?.status).toBe('configured');
    expect(snap.projects.find((x) => x.id === '123')?.documents[0]?.id).toBe('2024');
  });
});

describe('links and junctions', () => {
  it('a child folder that is a junction/symlink to a folder inside the root is refused for writing', async () => {
    const e = await env({ 'ANDW.md': workspace('W', [{ id: 'foo', path: 'linked' }]), 'real/README.md': '# R\n' });
    await fs.symlink(path.join(e.root, 'real'), path.join(e.root, 'linked'), 'junction');
    const before = await snapshotTree(e.root);
    const res = await e.svc.prepare(e.ctx(), await e.request('project:foo', projDraft({ id: 'foo' })));
    expect(res).toMatchObject({ ok: false, code: 'unsafe-path' });
    expect(await snapshotTree(e.root)).toBe(before);
  });

  it('a child folder that is a junction to a folder OUTSIDE the root is refused (and the outside is untouched)', async () => {
    const outside = await mk({ 'keep.md': '# K\n' });
    const e = await env({ 'ANDW.md': workspace('W', [{ id: 'foo', path: 'out' }]) });
    await fs.symlink(outside, path.join(e.root, 'out'), 'junction');
    const before = await snapshotTree(outside);
    const t = (await loadRoot({ rootId: 'r', realRoot: e.root, definitionsOnly: true })).setupTargets.find((x) => x.targetId === 'project:foo')!;
    const res = await e.svc.prepare(e.ctx(), { rootId: 'r', targetId: 'project:foo', expected: { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint }, draft: projDraft({ id: 'foo' }) });
    expect(res.ok).toBe(false);
    expect(await snapshotTree(outside)).toBe(before);
  });

  it('a link in the middle of the route is refused', async () => {
    const outside = await mk({});
    const e = await env({ 'ANDW.md': workspace('W', [{ id: 'foo', path: 'a/b/foo' }]), 'a/x.md': '# X\n' });
    await fs.rm(path.join(e.root, 'a'), { recursive: true });
    await fs.symlink(outside, path.join(e.root, 'a'), 'junction');
    await fs.mkdir(path.join(outside, 'b', 'foo'), { recursive: true });
    const res = await e.svc.prepare(e.ctx(), await e.request('project:foo', projDraft({ id: 'foo' })).catch(() => ({ rootId: 'r', targetId: 'project:foo', expected: { status: 'unconfigured' as const, kind: 'project' as const, dirPath: 'a/b/foo', definitionPath: 'a/b/foo/ANDW.md', fingerprint: 'a'.repeat(64) }, draft: projDraft({ id: 'foo' }) })));
    expect(res.ok).toBe(false);
    expect(await names(path.join(outside, 'b', 'foo'))).toEqual([]);
  });
});

describe('the race window (parent folder swapped for a junction)', () => {
  it('swap BEFORE the pin: caught by the second route check; the outside folder gets nothing', async () => {
    const outside = await mk({});
    let root = '';
    let dir = '';
    const hooks: SetupHooks = {
      afterRouteCheck: async () => {
        await fs.rename(dir, `${dir}-moved`);
        await fs.symlink(outside, dir, 'junction');
      },
    };
    const e = await env({ 'ANDW.md': workspace('W', [{ id: 'foo', path: 'foo' }]), 'foo/README.md': '# F\n' }, { hooks });
    root = e.root;
    dir = path.join(root, 'foo');
    const p = await okPrep(e, projDraft({ id: 'foo' }), 'project:foo');
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect(res).toMatchObject({ ok: false });
    expect(['unsafe-path', 'pin-failed']).toContain(!res.ok && res.code);
    expect(await names(outside)).toEqual([]);
    expect(await names(`${dir}-moved`)).toEqual(['README.md']);
  });

  it.skipIf(!WIN)('Windows: once pinned, the destination and every ancestor CANNOT be renamed, deleted or replaced (the window is closed)', async () => {
    const attempts: Record<string, string> = {};
    let dir = '';
    let root = '';
    const hooks: SetupHooks = {
      afterPin: async () => {
        const tryIt = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); attempts[name] = 'OK'; } catch (e) { attempts[name] = (e as { code?: string }).code ?? 'ERR'; } };
        await tryIt('rename-dest', () => fs.rename(dir, `${dir}-x`));
        await tryIt('rename-parent', () => fs.rename(path.dirname(dir), `${path.dirname(dir)}-x`));
        await tryIt('rename-root', () => fs.rename(root, `${root}-x`));
        await tryIt('rmdir-dest', () => fs.rm(dir, { recursive: true, force: true }));
      },
    };
    const e = await env({ 'ANDW.md': workspace('W', [{ id: 'foo', path: 'apps/foo' }]), 'apps/foo/README.md': '# F\n' }, { hooks });
    root = e.root;
    dir = path.join(root, 'apps', 'foo');
    const p = await okPrep(e, projDraft({ id: 'foo' }), 'project:foo');
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect(attempts['rename-dest']).toMatch(/EBUSY|EPERM|EACCES/);
    expect(attempts['rename-parent']).toMatch(/EBUSY|EPERM|EACCES/);
    expect(attempts['rename-root']).toMatch(/EBUSY|EPERM|EACCES/);
    expect(attempts['rmdir-dest']).not.toBe('OK');
    expect(res.ok).toBe(true);
    expect(await names(dir)).toEqual(expect.arrayContaining(['ANDW.md', 'README.md']));
  });

  it.skipIf(!WIN)('Windows: another program holding the folder open with a normal shared handle (editor / Explorer / watcher) no longer blocks the creation; the pin is taken through an entry inside it', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const other = await fs.open(e.root, 'r'); // e.g. another app / the watcher with a normal (shared) handle
    const p = await okPrep(e);
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    await other.close();
    expect(res.ok).toBe(true);
    expect(await names(e.root)).toEqual(['ANDW.md', 'README.md']);
  });

  it('UNPINNED (other platforms / seam): a swap after the last check cannot be prevented, only DETECTED after the fact, and nothing is deleted', async () => {
    const outside = await mk({});
    let dir = '';
    const hooks: SetupHooks = {
      beforeCreate: async () => {
        await fs.rename(dir, `${dir}-moved`);
        await fs.symlink(outside, dir, 'junction');
      },
    };
    const e = await env({ 'ANDW.md': workspace('W', [{ id: 'foo', path: 'foo' }]), 'foo/README.md': '# F\n' }, { hooks, unsafeUnpinnedForTests: true });
    dir = path.join(e.root, 'foo');
    const p = await okPrep(e, projDraft({ id: 'foo' }), 'project:foo');
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    // This is the documented residual window (ADR-047). It is reported, never hidden, and the file is left where it is.
    expect(res).toMatchObject({ ok: false, code: 'verify-failed', created: true });
    expect(await names(outside)).toEqual(['ANDW.md']);
  });

  it('root switch exactly at the last moment: nothing is written', async () => {
    let current = true;
    const hooks: SetupHooks = { beforeCreate: () => { current = false; } };
    const e = await env({ 'README.md': '# R\n' }, { hooks });
    const p = await okPrep(e);
    const res = await e.svc.commit(e.ctx({ isCurrent: () => current }), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect(res).toMatchObject({ ok: false, code: 'root-switched' });
    expect(await names(e.root)).toEqual(['README.md']);
  });
});

describe('errors while creating', () => {
  it('a failed / partial write is reported honestly and the file is NOT deleted; a new preview then says "exists"', async () => {
    const hooks: SetupHooks = { write: async (h) => { await h.write(Buffer.from('---\nandw'), 0, 8, 0); throw Object.assign(new Error('disk'), { code: 'EIO' }); } };
    const e = await env({ 'README.md': '# R\n' }, { hooks });
    const p = await okPrep(e);
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect(res).toMatchObject({ ok: false, code: 'write-failed', created: true, path: path.join(e.root, 'ANDW.md') });
    expect(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).toBe('---\nandw'); // left as is
    expect(await e.svc.prepare(e.ctx(), await e.request('root', projDraft()))).toMatchObject({ ok: false, code: 'exists' });
  });

  it('modified right after the write: the read-back check fails (verify-failed), nothing is deleted', async () => {
    const hooks: SetupHooks = { afterWrite: async (file) => { await fs.appendFile(file, 'TAMPER'); } };
    const e = await env({ 'README.md': '# R\n' }, { hooks });
    const p = await okPrep(e);
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect(res).toMatchObject({ ok: false, code: 'verify-failed', created: true });
    expect((await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8')).endsWith('TAMPER')).toBe(true);
  });

  it('no permission to create: permission-denied, no file, no success', async () => {
    const e = await env({ 'README.md': '# R\n' });
    const p = await okPrep(e);
    let restore: () => void;
    if (WIN) {
      execFileSync('icacls', [e.root, '/deny', '*S-1-1-0:(OI)(CI)(WD,AD)'], { stdio: 'ignore' });
      restore = () => execFileSync('icacls', [e.root, '/remove:d', '*S-1-1-0'], { stdio: 'ignore' });
    } else {
      if (process.getuid?.() === 0) return; // root ignores mode bits
      await fs.chmod(e.root, 0o555);
      restore = () => void fs.chmod(e.root, 0o755);
    }
    try {
      const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
      expect(res).toMatchObject({ ok: false, code: 'permission-denied' });
    } finally {
      restore();
    }
    expect(await names(e.root)).toEqual(['README.md']);
  });
});

describe('names and paths (Windows reserved names, Japanese, spaces, long paths)', () => {
  it('Japanese and spaced names/paths are written exactly, quoted where YAML needs it, and round-trip', async () => {
    const e = await env({ '設計 書/概要 メモ.md': '# 概要\n', 'a#b.md': '# H\n', "it's.md": '# Q\n' });
    const draft = projDraft({ name: 'true', documents: [{ id: 'k1', role: 'other', path: '設計 書/概要 メモ.md' }, { id: 'k2', role: 'other', path: 'a#b.md' }, { id: 'k3', role: 'other', path: "it's.md" }] });
    const p = await okPrep(e, draft);
    const res = await e.svc.commit(e.ctx(), { rootId: 'r', token: p.token, sha256: p.sha256 });
    expect(res.ok).toBe(true);
    const parsed = parseAndwDefinition(await fs.readFile(path.join(e.root, 'ANDW.md'), 'utf8'));
    expect(parsed.status === 'valid' && parsed.definition.name).toBe('true');
    expect(parsed.status === 'valid' && parsed.definition.type === 'project' && parsed.definition.documents.map((d) => d.path)).toEqual(['設計 書/概要 メモ.md', 'a#b.md', "it's.md"]);
  });

  it('a long destination path (> 260 chars on Windows) either works or is refused cleanly; never a crash, never a stray file', async () => {
    const seg = 'x'.repeat(60);
    const rel = [seg, seg, seg, seg, 'proj'].join('/');
    const e = await env({ 'ANDW.md': workspace('W', [{ id: 'long', path: rel }]), [`${rel}/README.md`]: '# L\n' }).catch(() => null);
    if (!e) return; // the OS cannot even create the fixture
    const t = (await loadRoot({ rootId: 'r', realRoot: e.root, definitionsOnly: true })).setupTargets.find((x) => x.targetId === 'project:long');
    if (!t || t.status !== 'unconfigured') return;
    const res = await e.svc.prepare(e.ctx(), { rootId: 'r', targetId: 'project:long', expected: { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint }, draft: projDraft({ id: 'long' }) });
    if (!res.ok) return;
    const c = await e.svc.commit(e.ctx(), { rootId: 'r', token: res.preview.token, sha256: res.preview.sha256 });
    expect(typeof c.ok).toBe('boolean');
    expect((await names(path.join(e.root, ...rel.split('/')))).sort()).toEqual(c.ok ? ['ANDW.md', 'README.md'] : ['README.md']);
  });
});
