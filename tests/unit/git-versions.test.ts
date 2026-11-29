/**
 * The text of past / current versions of a document. Real `git` against temporary repositories.
 * Covers: same path, rename, deletion, untracked, rewritten history, object kinds (symlink / submodule), binary / invalid UTF-8 / oversized,
 * request validation, hostile repository configuration (clean / process filters, textconv, external diff, fsmonitor …), concurrency, read-only.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { GIT_NULL_FILE, GitHistoryService } from '../../src/main/git-history';
import { VersionService, decodeText } from '../../src/main/git-versions';
import { readMarkdownBytesInsideRoot } from '../../src/main/safe-fs';
import type { VersionRef, VersionsResult } from '../../src/shared/versions';

// Scoped time budget: real `git` processes, several per test; see tests/unit/git-history.test.ts. The global default is unchanged.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 }); // hookTimeout: the final temp-folder clean-up is also slow under load

const tmp = mkdtempSync(path.join(os.tmpdir(), 'andw-ver-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const fresh = (name: string): string => {
  const dir = path.join(tmp, `${name}-${++counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: GIT_NULL_FILE, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: '作者', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: '作者', GIT_COMMITTER_EMAIL: 'a@example.invalid' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, env: ENV, encoding: 'utf8' });
const real = (p: string) => path.resolve(realpathSync.native(p)); // in-process: a node child process per call cost ~50 ms alone and seconds under load
function repo(name: string): string {
  const dir = fresh(name);
  git(dir, 'init', '-q', '-b', 'main');
  return dir;
}
const sha = (dir: string, rev = 'HEAD') => git(dir, 'rev-parse', rev).trim();
const commitAll = (dir: string, msg: string) => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty-message', '-m', msg);
  return sha(dir);
};

const g = (s: string): VersionRef => ({ kind: 'git', sha: s });
const CURRENT: VersionRef = { kind: 'current' };
const make = (opts: ConstructorParameters<typeof VersionService>[1] = {}, gitOpts: ConstructorParameters<typeof GitHistoryService>[0] = {}) => {
  const history = new GitHistoryService(gitOpts);
  return { history, versions: new VersionService(history, opts) };
};
const okv = (r: VersionsResult) => {
  if (!r.ok) throw new Error(`unavailable: ${r.reason}${r.side ? ` (${r.side})` : ''}`);
  return r;
};
const req = (dir: string, p: string, base: string, from: VersionRef, to: VersionRef) => ({ rootId: 'r', path: p, base, from, to });

function hashTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

describe('versions of one document', () => {
  it('two commits and commit vs current: the exact bytes of each version, with their paths', async () => {
    const dir = repo('basic');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v1\n本文 🎉\r\n');
    const c1 = commitAll(dir, 'one');
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v2\n');
    const c2 = commitAll(dir, 'two');
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v3 uncommitted\n');
    const { versions } = make();
    const root = real(dir);

    const pair = okv(await versions.versions(root, req(dir, 'docs/a.md', c2, g(c1), g(c2))));
    expect(pair.from).toMatchObject({ path: 'docs/a.md', text: '# v1\n本文 🎉\r\n', size: Buffer.byteLength('# v1\n本文 🎉\r\n') });
    expect(pair.to).toMatchObject({ path: 'docs/a.md', text: '# v2\n' });

    const vsCurrent = okv(await versions.versions(root, req(dir, 'docs/a.md', c2, g(c2), CURRENT)));
    expect(vsCurrent.from.text).toBe('# v2\n');
    expect(vsCurrent.to).toMatchObject({ ref: { kind: 'current' }, path: 'docs/a.md', text: '# v3 uncommitted\n' });
  });

  it('a rename: each commit is read from the path git reports for it; the caller never supplies one', async () => {
    const dir = repo('rename');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'old.md'), '# original\n\nsome stable body text so that git recognises the rename\n');
    const c1 = commitAll(dir, 'one');
    git(dir, 'mv', 'docs/old.md', 'docs/new.md');
    const c2 = commitAll(dir, 'renamed');
    writeFileSync(path.join(dir, 'docs', 'new.md'), '# edited\n\nsome stable body text so that git recognises the rename\n');
    const c3 = commitAll(dir, 'edited');
    const { versions } = make();
    const r = okv(await versions.versions(real(dir), req(dir, 'docs/new.md', c3, g(c1), g(c3))));
    expect(r.from).toMatchObject({ path: 'docs/old.md', text: '# original\n\nsome stable body text so that git recognises the rename\n' });
    expect(r.to).toMatchObject({ path: 'docs/new.md' });
    expect(okv(await versions.versions(real(dir), req(dir, 'docs/new.md', c3, g(c2), CURRENT))).from.path).toBe('docs/new.md');
  });

  it('a commit where the document does not exist (removed / not yet created) is explained; a commit outside the followed history is not found', async () => {
    const dir = repo('missing');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# a\n');
    const c1 = commitAll(dir, 'one');
    git(dir, 'rm', '-q', 'docs/a.md');
    const removed = commitAll(dir, 'removed');
    mkdirSync(path.join(dir, 'docs'), { recursive: true });
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# back\n');
    writeFileSync(path.join(dir, 'other.md'), '# other\n');
    const c3 = commitAll(dir, 'readded and other');
    writeFileSync(path.join(dir, 'other.md'), '# other changed\n');
    const unrelated = commitAll(dir, 'only other.md');
    const { versions } = make();
    const root = real(dir);
    const head = sha(dir);
    expect(await versions.versions(root, req(dir, 'docs/a.md', head, g(removed), g(c3)))).toMatchObject({ ok: false, reason: 'missing-at-commit', side: 'from' });
    expect(okv(await versions.versions(root, req(dir, 'docs/a.md', head, g(c1), g(c3)))).to.text).toBe('# back\n');
    expect(await versions.versions(root, req(dir, 'docs/a.md', head, g(c1), g(unrelated)))).toMatchObject({ ok: false, reason: 'version-not-found', side: 'to' });
    expect(await versions.versions(root, req(dir, 'docs/a.md', head, g('a'.repeat(40)), g(c1)))).toMatchObject({ ok: false, reason: 'version-not-found', side: 'from' });
  });

  it('untracked / no repository / current-only comparisons', async () => {
    const dir = repo('untracked');
    writeFileSync(path.join(dir, 'seed.md'), '# seed\n');
    const c1 = commitAll(dir, 'seed');
    writeFileSync(path.join(dir, 'new.md'), '# not tracked\n');
    const { versions } = make();
    const root = real(dir);
    expect(await versions.versions(root, req(dir, 'new.md', c1, g(c1), CURRENT))).toMatchObject({ ok: false, reason: 'version-not-found' });
    expect(okv(await versions.versions(root, req(dir, 'new.md', c1, CURRENT, CURRENT))).to.text).toBe('# not tracked\n'); // current needs no git at all

    const plain = fresh('plain');
    writeFileSync(path.join(plain, 'a.md'), '# a\n');
    expect(await versions.versions(real(plain), req(plain, 'a.md', 'a'.repeat(40), g('b'.repeat(40)), CURRENT))).toMatchObject({ ok: false, reason: 'no-repo' });
    expect(okv(await versions.versions(real(plain), req(plain, 'a.md', 'a'.repeat(40), CURRENT, CURRENT))).from.text).toBe('# a\n');
    rmSync(path.join(plain, 'a.md'));
    expect(await versions.versions(real(plain), req(plain, 'a.md', 'a'.repeat(40), CURRENT, CURRENT))).toMatchObject({ ok: false, reason: 'current-unavailable', side: 'from' });
  });

  it('rewritten history: a pruned base is "history changed"; a commit from another branch is not found', async () => {
    const dir = repo('rewritten');
    writeFileSync(path.join(dir, 'a.md'), '# 1\n');
    const c1 = commitAll(dir, 'one');
    writeFileSync(path.join(dir, 'a.md'), '# 2\n');
    const c2 = commitAll(dir, 'two');
    writeFileSync(path.join(dir, 'a.md'), '# 3\n');
    const c3 = commitAll(dir, 'three');
    const { versions } = make();
    const root = real(dir);
    git(dir, 'reset', '-q', '--hard', c1);
    writeFileSync(path.join(dir, 'a.md'), '# other branch\n');
    commitAll(dir, 'divergent');
    // c2 / c3 still exist as objects (reflog) but are not part of HEAD's followed history any more
    expect(await versions.versions(root, req(dir, 'a.md', sha(dir), g(c1), g(c3)))).toMatchObject({ ok: false, reason: 'version-not-found', side: 'to' });
    // with the OLD base the old list is still consistent
    expect(okv(await versions.versions(root, req(dir, 'a.md', c3, g(c2), g(c3)))).from.text).toBe('# 2\n');
    git(dir, 'reflog', 'expire', '--expire=now', '--all');
    git(dir, 'gc', '-q', '--prune=now');
    expect(await versions.versions(root, req(dir, 'a.md', c3, g(c2), g(c3)))).toMatchObject({ ok: false, reason: 'history-changed' });
  });
});

describe('what a version may be', () => {
  /** A commit whose entry for `docs/a.md` is a crafted tree entry. */
  function withEntry(name: string, mode: string, object: (dir: string) => string) {
    const dir = repo(name);
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# plain\n');
    const c1 = commitAll(dir, 'plain');
    git(dir, 'update-index', '--cacheinfo', `${mode},${object(dir)},docs/a.md`);
    git(dir, 'commit', '-q', '-m', 'special entry');
    return { dir, c1, c2: sha(dir) };
  }

  it.each([
    ['a symbolic link', '120000', (d: string) => execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: d, env: ENV, input: '../../etc/passwd', encoding: 'utf8' }).trim()],
    ['a submodule (gitlink)', '160000', () => 'e'.repeat(40)],
  ])('%s is refused, not followed', async (_n, mode, object) => {
    const { dir, c1, c2 } = withEntry(`entry-${mode}`, mode, object);
    const { versions } = make();
    expect(await versions.versions(real(dir), req(dir, 'docs/a.md', c2, g(c2), g(c1)))).toMatchObject({ ok: false, reason: 'not-a-document', side: 'from' });
    expect(okv(await versions.versions(real(dir), req(dir, 'docs/a.md', c2, g(c1), g(c1)))).to.text).toBe('# plain\n'); // the ordinary version still works
  });

  it('a commit in which the document carries a name that is not a safe document name is refused and never read', async () => {
    const dir = repo('badname');
    writeFileSync(path.join(dir, 'a.md'), '# a\n\nstable body so that the rename is recognised\n');
    const c1 = commitAll(dir, 'one');
    git(dir, 'mv', 'a.md', '.env.md'); // a secret-looking name: git follows the rename, ANDW must not read it
    const c2 = commitAll(dir, 'renamed to .env.md');
    git(dir, 'mv', '.env.md', 'c.md');
    const c3 = commitAll(dir, 'renamed to c.md');
    const { versions } = make();
    const root = real(dir);
    expect(await versions.versions(root, req(dir, 'c.md', c3, g(c1), g(c2)))).toMatchObject({ ok: false, reason: 'not-a-document', side: 'to' });
    expect(okv(await versions.versions(root, req(dir, 'c.md', c3, g(c1), g(c3)))).from.path).toBe('a.md');
  });

  it('binary data, invalid UTF-8 and oversized versions are refused; BOM is dropped; CRLF / emoji / combining marks survive', async () => {
    const dir = repo('content');
    writeFileSync(path.join(dir, 'a.md'), Buffer.from('# ok\n'));
    const ok1 = commitAll(dir, 'ok');
    writeFileSync(path.join(dir, 'a.md'), Buffer.from([0x23, 0x20, 0x62, 0x69, 0x6e, 0x00, 0x0a]));
    const bin = commitAll(dir, 'binary');
    writeFileSync(path.join(dir, 'a.md'), Buffer.from([0x23, 0x20, 0x83, 0x65, 0x83, 0x58, 0x83, 0x67, 0x0a])); // Shift_JIS bytes
    const sjis = commitAll(dir, 'shift-jis');
    writeFileSync(path.join(dir, 'a.md'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# bom\r\n日本語 é 🎉\r\n')]));
    const bom = commitAll(dir, 'bom');
    writeFileSync(path.join(dir, 'a.md'), '# big\n' + 'x'.repeat(5000) + '\n');
    const big = commitAll(dir, 'big');
    const { versions } = make({ maxBytes: 1000 });
    const root = real(dir);
    const head = sha(dir);
    expect(await versions.versions(root, req(dir, 'a.md', head, g(ok1), g(bin)))).toMatchObject({ ok: false, reason: 'not-text', side: 'to' });
    expect(await versions.versions(root, req(dir, 'a.md', head, g(sjis), g(ok1)))).toMatchObject({ ok: false, reason: 'not-text', side: 'from' });
    expect(await versions.versions(root, req(dir, 'a.md', head, g(ok1), g(big)))).toMatchObject({ ok: false, reason: 'version-too-large', side: 'to' });
    expect(await versions.versions(root, req(dir, 'a.md', head, CURRENT, g(ok1)))).toMatchObject({ ok: false, reason: 'version-too-large', side: 'from' }); // the current file is the same big file
    const text = okv(await make().versions.versions(root, req(dir, 'a.md', head, g(bom), g(ok1)))).from.text;
    expect(text).toBe('# bom\r\n日本語 é 🎉\r\n');
  });

  it('decodeText', () => {
    expect(decodeText(Buffer.from('plain'))).toBe('plain');
    expect(decodeText(Buffer.from([0xef, 0xbb, 0xbf, 0x61]))).toBe('a');
    expect(decodeText(Buffer.from([0x61, 0x00]))).toBeNull();
    expect(decodeText(Buffer.from([0xff, 0xfe]))).toBeNull();
    expect(decodeText(Buffer.from(''))).toBe('');
  });
});

describe('requests are validated', () => {
  it.each([
    ['not an object', 'x'],
    ['no path', { rootId: 'r', base: 'a'.repeat(40), from: CURRENT, to: CURRENT }],
    ['a base that is a ref name', { rootId: 'r', path: 'a.md', base: 'main', from: CURRENT, to: CURRENT }],
    ['a short base', { rootId: 'r', path: 'a.md', base: 'abcdef1', from: CURRENT, to: CURRENT }],
    ['a ref name as a version', { rootId: 'r', path: 'a.md', base: 'a'.repeat(40), from: { kind: 'git', sha: 'HEAD' }, to: CURRENT }],
    ['an option-like version', { rootId: 'r', path: 'a.md', base: 'a'.repeat(40), from: { kind: 'git', sha: '--all' }, to: CURRENT }],
    ['a rev:path version', { rootId: 'r', path: 'a.md', base: 'a'.repeat(40), from: { kind: 'git', sha: `${'a'.repeat(40)}:a.md` }, to: CURRENT }],
    ['an unknown kind', { rootId: 'r', path: 'a.md', base: 'a'.repeat(40), from: { kind: 'worktree' }, to: CURRENT }],
    ['a missing side', { rootId: 'r', path: 'a.md', base: 'a'.repeat(40), from: CURRENT }],
    ['an unsafe path', { rootId: 'r', path: '../a.md', base: 'a'.repeat(40), from: CURRENT, to: CURRENT }],
  ])('%s → invalid-request, git is never looked up', async (_n, request) => {
    const dir = repo('validate');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    const { versions } = make({}, { findGit: async () => { throw new Error('git must not be looked up'); } });
    expect(await versions.versions(real(dir), request)).toMatchObject({ ok: false, reason: 'invalid-request' });
  });

  it('a snapshot version is refused as unsupported when no snapshot service is attached (the app attaches one); a malformed id is an invalid request', async () => {
    const dir = repo('snapshot');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    const { versions } = make();
    expect(await versions.versions(real(dir), req(dir, 'a.md', 'a'.repeat(40), { kind: 'snapshot', id: 'a'.repeat(32) }, CURRENT))).toMatchObject({ ok: false, reason: 'unsupported-ref', side: 'from' });
    expect(await versions.versions(real(dir), req(dir, 'a.md', 'a'.repeat(40), { kind: 'snapshot', id: 's1' }, CURRENT))).toMatchObject({ ok: false, reason: 'invalid-request' });
  });
});

describe('the current file', () => {
  it('a file that changes between the two reads is "changed during read" (never a mixed result)', async () => {
    const dir = repo('changing');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    let n = 0;
    const flaky: typeof readMarkdownBytesInsideRoot = async (root, rel, max) => {
      const r = await readMarkdownBytesInsideRoot(root, rel, max);
      return r.ok ? { ...r, bytes: Buffer.concat([r.bytes, Buffer.from(n++ === 0 ? '' : 'changed')]) } : r;
    };
    const { versions } = make({ readCurrent: flaky });
    expect(await versions.versions(real(dir), req(dir, 'a.md', 'a'.repeat(40), CURRENT, CURRENT))).toMatchObject({ ok: false, reason: 'changed-during-read', side: 'from' });
  });
});

describe('safety: nothing configured in the repository may run, nothing may be written', () => {
  function marker(dir: string, name: string) {
    const script = path.join(dir, `${name}.js`).replace(/\\/g, '/');
    const out = path.join(dir, `${name}.ran`).replace(/\\/g, '/');
    writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(out)}, 'ran\\n');`);
    const node = process.execPath.replace(/\\/g, '/');
    return { cmd: `\\"${node}\\" \\"${script}\\"`, ran: () => existsSync(out) };
  }

  it('clean / smudge / process filters, textconv, external diff, fsmonitor, pager, gpg and aliases never start while versions are read', async () => {
    const tools = fresh('hostile-tools');
    const names = ['clean', 'smudge', 'process', 'textconv', 'extdiff', 'fsmonitor', 'pager', 'gpg', 'alias'];
    const m = Object.fromEntries(names.map((n) => [n, marker(tools, n)]));
    const dir = repo('hostile');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, '.gitattributes'), '*.md diff=evil filter=evil\n');
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v1\n');
    const c1 = commitAll(dir, 'one');
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v2\n');
    const c2 = commitAll(dir, 'two');
    mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
    writeFileSync(path.join(dir, '.git', 'info', 'attributes'), '*.md diff=evil filter=evil\n');
    const cfg = path.join(dir, '.git', 'config');
    writeFileSync(
      cfg,
      readFileSync(cfg, 'utf8') +
        [
          '',
          '[filter "evil"]', `\tclean = ${m.clean!.cmd}`, `\tsmudge = ${m.smudge!.cmd}`, `\tprocess = ${m.process!.cmd}`,
          '[diff "evil"]', `\ttextconv = ${m.textconv!.cmd}`, `\tcommand = ${m.extdiff!.cmd}`,
          '[diff]', `\texternal = ${m.extdiff!.cmd}`,
          '[core]', `\tfsmonitor = ${m.fsmonitor!.cmd}`, `\tpager = ${m.pager!.cmd}`,
          '[log]', '\tshowSignature = true', '[gpg]', `\tprogram = ${m.gpg!.cmd}`,
          '[alias]', `\tcat-file = !${m.alias!.cmd}`, `\tls-tree = !${m.alias!.cmd}`, `\tlog = !${m.alias!.cmd}`,
          '',
        ].join('\n'),
    );
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v3 edited in the working tree\n'); // the file the old comparison would have run through the filters
    const { versions } = make();
    const root = real(dir);
    const head = sha(dir);
    const a = okv(await versions.versions(root, req(dir, 'docs/a.md', head, g(c1), g(c2))));
    expect([a.from.text, a.to.text]).toEqual(['# v1\n', '# v2\n']);
    expect(okv(await versions.versions(root, req(dir, 'docs/a.md', head, g(c2), CURRENT))).to.text).toBe('# v3 edited in the working tree\n');
    for (const [name, mk] of Object.entries(m)) expect(mk.ran(), `${name} must not run`).toBe(false);
  });

  it('repositories that read from outside the folder are refused before git starts (links, alternates, include)', async () => {
    const dir = repo('layout');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    const c1 = commitAll(dir, 'one');
    mkdirSync(path.join(dir, '.git', 'objects', 'info'), { recursive: true });
    writeFileSync(path.join(dir, '.git', 'objects', 'info', 'alternates'), '/elsewhere/objects\n');
    const { versions } = make({}, { findGit: async () => { throw new Error('git must not start'); } });
    expect(await versions.versions(real(dir), req(dir, 'a.md', c1, g(c1), CURRENT))).toMatchObject({ ok: false, reason: 'unsupported-repo' });
  });

  it('is read-only: the folder, the documents, ANDW.md and the whole .git are byte-identical afterwards (index untouched)', async () => {
    const dir = repo('readonly');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# 1\n');
    writeFileSync(path.join(dir, 'ANDW.md'), '---\nandw_version: 1\ntype: project\nid: x\nname: x\n---\n');
    const c1 = commitAll(dir, 'one');
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# 2\n');
    const c2 = commitAll(dir, 'two');
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# 3 edited\n');
    const before = hashTree(dir);
    const indexTime = statSync(path.join(dir, '.git', 'index')).mtimeMs;
    const { versions } = make();
    for (let i = 0; i < 3; i++) {
      okv(await versions.versions(real(dir), req(dir, 'docs/a.md', c2, g(c1), g(c2))));
      okv(await versions.versions(real(dir), req(dir, 'docs/a.md', c2, g(c2), CURRENT)));
    }
    expect(hashTree(dir)).toEqual(before);
    expect(statSync(path.join(dir, '.git', 'index')).mtimeMs).toBe(indexTime);
  });

  it('shares the one git queue: a newer request (history or versions) supersedes an older one, and results never cross folders', async () => {
    const a = repo('queueA');
    const b = repo('queueB');
    const heads: string[] = [];
    for (const [d, text] of [[a, '# in A\n'], [b, '# in B\n']] as const) {
      writeFileSync(path.join(d, 'x.md'), text);
      heads.push(commitAll(d, 'c'));
    }
    const { versions, history } = make();
    const first = versions.versions(real(a), req(a, 'x.md', heads[0]!, g(heads[0]!), CURRENT));
    const second = versions.versions(real(b), req(b, 'x.md', heads[1]!, g(heads[1]!), CURRENT));
    const [r1, r2] = await Promise.all([first, second]);
    expect(okv(r2).from.text).toBe('# in B\n');
    expect(r1.ok === false || okv(r1).from.text === '# in A\n').toBe(true); // never B's text for A's request
    history.cancel();
    expect(okv(await versions.versions(real(a), req(a, 'x.md', heads[0]!, g(heads[0]!), CURRENT))).from.text).toBe('# in A\n');
  });
});

describe('SHA-256 repositories', () => {
  it('versions of a document in a SHA-256 object-format repository are read the same way', async () => {
    const dir = fresh('sha256');
    git(dir, 'init', '-q', '-b', 'main', '--object-format=sha256');
    writeFileSync(path.join(dir, 'a.md'), '# one\n');
    const c1 = commitAll(dir, 'one');
    writeFileSync(path.join(dir, 'a.md'), '# two\n');
    const c2 = commitAll(dir, 'two');
    expect(c1).toHaveLength(64);
    const { versions, history } = make();
    const root = real(dir);
    const list = await history.history(root, 'a.md', 0);
    expect(list.ok && list.state === 'history' ? list.commits.map((c) => c.sha) : null).toEqual([c2, c1]);
    const r = okv(await versions.versions(root, req(dir, 'a.md', c2, g(c1), g(c2))));
    expect([r.from.text, r.to.text]).toEqual(['# one\n', '# two\n']);
  });
});

describe('the current file is validated as BYTES before any decoding', () => {
  /** A file whose bytes are not UTF-8 in the middle of an otherwise normal document. */
  const SJIS = Buffer.concat([Buffer.from('# テスト\n'), Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]), Buffer.from('\n本文\n')]); // "テスト" in Shift_JIS
  const TRUNCATED = Buffer.concat([Buffer.from('# 途中で壊れた\n'), Buffer.from('日本語', 'utf8').subarray(0, 2)]); // a multi-byte character cut in half at the end
  const LONE_CONTINUATION = Buffer.from([0x23, 0x20, 0x80, 0x0a]); // 0x80 is a continuation byte with no lead byte
  const OVERLONG = Buffer.from([0x23, 0x20, 0xc0, 0xaf, 0x0a]); // an over-long encoding of "/"

  it.each([
    ['Shift_JIS bytes', SJIS],
    ['a multi-byte character cut in half', TRUNCATED],
    ['a lone continuation byte', LONE_CONTINUATION],
    ['an over-long encoding', OVERLONG],
    ['a NUL byte', Buffer.from([0x23, 0x20, 0x00, 0x0a])],
    ['UTF-16LE with BOM', Buffer.from([0xff, 0xfe, 0x23, 0x00, 0x0a, 0x00])],
  ])('current version with %s is refused as not-text, not shown with replacement characters', async (_n, bytes) => {
    const dir = repo('r1-current');
    writeFileSync(path.join(dir, 'a.md'), '# ok\n');
    const c1 = commitAll(dir, 'ok');
    writeFileSync(path.join(dir, 'a.md'), bytes);
    const { versions } = make();
    const r = await versions.versions(real(dir), req(dir, 'a.md', c1, g(c1), CURRENT));
    expect(r).toMatchObject({ ok: false, reason: 'not-text', side: 'to' });
    const alone = await versions.versions(real(dir), req(dir, 'a.md', c1, CURRENT, CURRENT)); // no git involved
    expect(alone).toMatchObject({ ok: false, reason: 'not-text', side: 'from' });
  });

  it('valid UTF-8 still works: Japanese, emoji, combining marks, BOM, CRLF / LF / CR, and the bytes are reported exactly', async () => {
    const dir = repo('r1-valid');
    const body = '# 日本語 é 🎉\r\n本文\nCR だけ\r最後';
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]);
    writeFileSync(path.join(dir, 'a.md'), bytes);
    const { versions } = make();
    const r = okv(await versions.versions(real(dir), req(dir, 'a.md', 'a'.repeat(40), CURRENT, CURRENT)));
    expect(r.from.text).toBe(body); // BOM dropped, line endings untouched
    expect(r.from.size).toBe(bytes.length); // the size is the file's byte size
    expect(r.from.bom).toBe(true);
  });

  it('the size limit is applied to the bytes before they are read, and an empty file is fine', async () => {
    const dir = repo('r1-size');
    writeFileSync(path.join(dir, 'a.md'), 'x'.repeat(2000));
    writeFileSync(path.join(dir, 'e.md'), '');
    const { versions } = make({ maxBytes: 1000 });
    expect(await versions.versions(real(dir), req(dir, 'a.md', 'a'.repeat(40), CURRENT, CURRENT))).toMatchObject({ ok: false, reason: 'version-too-large' });
    expect(okv(await versions.versions(real(dir), req(dir, 'e.md', 'a'.repeat(40), CURRENT, CURRENT))).from).toMatchObject({ text: '', size: 0, bom: false });
  });

  it('a file whose BYTES change between the two reads is refused even when its decoded text would be the same', async () => {
    const dir = repo('r1-race');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    let n = 0;
    const flaky = async (r: string, rel: string) => {
      const x = await readMarkdownBytesInsideRoot(r, rel);
      return x.ok && n++ === 1 ? { ...x, bytes: Buffer.concat([x.bytes, Buffer.from([0xef, 0xbb, 0xbf])]) } : x; // a trailing BOM-looking change on the second read
    };
    const { versions } = make({ readCurrent: flaky as never });
    expect(await versions.versions(real(dir), req(dir, 'a.md', 'a'.repeat(40), CURRENT, CURRENT))).toMatchObject({ ok: false, reason: 'changed-during-read' });
  });
});
