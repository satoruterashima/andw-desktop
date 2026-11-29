/**
 * Read-only Git history. Real `git` against temporary repositories; nothing outside the temp folder is touched.
 * Covers: argument allow-list, environment, executable lookup, repository layout checks, parsing of untrusted commit text, the service
 * (history / rename / untracked / empty repo / paging / limits / root switch / concurrency), hostile repository config
 * (no external program may start), and that the repository and the documents are byte-identical afterwards.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  GIT_GLOBAL_ARGS,
  GIT_NULL_FILE,
  GIT_SUBCOMMANDS,
  GitHistoryService,
  MAX_INSPECT_ENTRIES,
  logFormat,
  logNamesFormat,
  newNonce,
  assertAllowedGitArgs,
  classifyGitFailure,
  findGit,
  gitEnv,
  inspectRepo,
  isSafeDocPath,
  parseLog,
  unsafeConfigKey,
} from '../../src/main/git-history';
import { GIT_HISTORY_MAX, GIT_HISTORY_PAGE, type GitHistoryResult } from '../../src/shared/git-history';

// Scoped time budget: these tests start real `git` processes (several per test); under heavy parallel load one process takes seconds, which is
// above Vitest's 5 s default. Only THIS file gets the larger budget; the global default is unchanged. Measured: 0.1-3 s alone.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 }); // hookTimeout: the final temp-folder clean-up is also slow under load

const tmp = mkdtempSync(path.join(os.tmpdir(), 'andw-git-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const fresh = (name: string): string => {
  const dir = path.join(tmp, `${name}-${++counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const TEST_ENV = { ...process.env, GIT_CONFIG_GLOBAL: GIT_NULL_FILE, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: '作者 太郎', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: '作者 太郎', GIT_COMMITTER_EMAIL: 'a@example.invalid' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, env: TEST_ENV, encoding: 'utf8' });
const commit = (cwd: string, message: string, date?: string) => git(cwd, 'commit', '-q', '--allow-empty-message', '-m', message, ...(date ? ['--date', date] : []));
function repo(name: string): string {
  const dir = fresh(name);
  git(dir, 'init', '-q', '-b', 'main');
  return dir;
}
/** realpath like the app's roots (the temp dir may sit behind a short-name / link). */
const real = (p: string) => path.resolve(realpathSync.native(p)); // in-process: a node child process per call cost ~50 ms alone and seconds under load

const svc = (extra: ConstructorParameters<typeof GitHistoryService>[0] = {}) => new GitHistoryService(extra);
const ok = (r: GitHistoryResult) => {
  if (!r.ok) throw new Error(`unavailable: ${r.reason}`);
  return r;
};
const historyOf = (r: GitHistoryResult) => {
  const x = ok(r);
  if (x.state !== 'history') throw new Error(`state ${x.state}`);
  return x;
};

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

const G = GIT_GLOBAL_ARGS;
const argv = (...rest: string[]) => [...G, ...rest];

describe('argument allow-list', () => {
  it('the fixed global options restrict config, pager, locks, network and pathspec magic', () => {
    expect(G).toEqual(expect.arrayContaining(['--no-pager', '--no-optional-locks', '--literal-pathspecs']));
    const joined = G.join(' ');
    for (const c of ['core.fsmonitor=false', 'core.quotepath=false', 'core.pager=cat', 'log.showSignature=false', 'protocol.allow=never']) expect(joined).toContain(c);
  });

  it('accepts exactly the read-only invocations the service uses (none of them reads the working tree)', () => {
    expect(() => assertAllowedGitArgs(argv('rev-parse', '--show-toplevel'))).not.toThrow();
    expect(() => assertAllowedGitArgs(argv('rev-parse', '--verify', 'HEAD'))).not.toThrow();
    expect(() => assertAllowedGitArgs(argv('log', '-n', '51', '-z', '--follow', '--no-color', '--no-ext-diff', '--no-textconv', '--encoding=UTF-8', logFormat(newNonce()), 'a'.repeat(40), '--', 'docs/a.md'))).not.toThrow();
    expect(() => assertAllowedGitArgs(argv('log', '-n', '51', '-z', '--follow', logFormat(newNonce()), 'b'.repeat(64), '--', 'docs/a.md'))).not.toThrow(); // SHA-256 repositories
    expect(() => assertAllowedGitArgs(argv('ls-files', '-z', '--stage', '--', 'docs/設計.md'))).not.toThrow();
    expect(() => assertAllowedGitArgs(argv('log', '-n', '501', '-z', '--follow', '--no-color', '--no-ext-diff', '--no-textconv', '--encoding=UTF-8', '--name-only', logNamesFormat(newNonce()), 'a'.repeat(40), '--', 'docs/a.md'))).not.toThrow();
    expect(() => assertAllowedGitArgs(argv('ls-tree', '-z', '--long', 'a'.repeat(40), '--', 'docs/設計.md'))).not.toThrow(); // object database only
    expect(() => assertAllowedGitArgs(argv('cat-file', 'blob', 'b'.repeat(40)))).not.toThrow();
    expect(Object.keys(GIT_SUBCOMMANDS).sort()).toEqual(['cat-file', 'log', 'ls-files', 'ls-tree', 'rev-parse']);
  });

  it.each(['fetch', 'pull', 'commit', 'reset', 'checkout', 'stash', 'add', 'push', 'clone', 'config', 'show', 'remote', 'rm', 'mv', 'gc', 'clean', 'restore', 'switch', 'merge', 'rebase', 'tag', 'branch', 'status', 'grep', 'diff', 'diff-files', 'diff-index', 'update-index', 'blame', 'archive', 'checkout-index', 'hash-object', 'mktree', 'for-each-ref', 'rev-list', 'show-ref', 'cat-file-batch', '__proto__', 'constructor'])('refuses the sub-command %s', (sub) => {
    expect(() => assertAllowedGitArgs(argv(sub, '--', 'a.md'))).toThrow();
    expect(() => assertAllowedGitArgs(argv(sub))).toThrow();
  });

  it.each([
    ['global options missing', ['log', '--', 'a.md']],
    ['global options reordered', [...G].reverse().concat(['log', '--', 'a.md'])],
    ['an extra -c before the sub-command', [...G, '-c', 'core.fsmonitor=/bin/evil', 'log', '--', 'a.md']],
    ['-C', argv('-C', '/', 'log', '--', 'a.md')],
    ['--git-dir', argv('--git-dir=/x', 'log', '--', 'a.md')],
    ['--exec-path', argv('--exec-path=/x', 'log', '--', 'a.md')],
    ['--output', argv('log', '--output=/tmp/x', '--', 'a.md')],
    ['the working-tree comparison that ran clean filters (git diff --quiet HEAD)', argv('diff', '--no-ext-diff', '--no-textconv', '--quiet', 'HEAD', '--', 'a.md')],
    ['ls-files with -m (working-tree comparison)', argv('ls-files', '-m', '--', 'a.md')],
    ['ls-files with -o / --others', argv('ls-files', '-o', '--', 'a.md')],
    ['ls-files --eol (reads the working tree)', argv('ls-files', '--eol', '--', 'a.md')],
    ['a branch name as the revision of log', argv('log', 'main', '--', 'a.md')],
    ['a range as the revision of log', argv('log', `${'a'.repeat(40)}..${'b'.repeat(40)}`, '--', 'a.md')],
    ['a short object name as the revision of log', argv('log', 'abcdef1', '--', 'a.md')],
    ['HEAD~1 as the revision of log', argv('log', 'HEAD~1', '--', 'a.md')],
    ['an option-like revision of log', argv('log', '--all', `${'a'.repeat(40)}`, '--', 'a.md')],
    ['rev-parse of an arbitrary revision', argv('rev-parse', '--verify', 'main')],
    ['cat-file with a ref instead of an object name', argv('cat-file', 'blob', 'HEAD')],
    ['cat-file with rev:path syntax', argv('cat-file', 'blob', `${'a'.repeat(40)}:docs/a.md`)],
    ['cat-file -p', argv('cat-file', '-p', 'a'.repeat(40))],
    ['cat-file --textconv (runs textconv programs)', argv('cat-file', '--textconv', 'blob', 'a'.repeat(40))],
    ['cat-file --filters (runs the smudge / clean filters)', argv('cat-file', '--filters', 'blob', 'a'.repeat(40))],
    ['cat-file --batch', argv('cat-file', '--batch')],
    ['cat-file of another type', argv('cat-file', 'commit', 'a'.repeat(40))],
    ['cat-file with a path', argv('cat-file', 'blob', 'a'.repeat(40), '--', 'a.md')],
    ['ls-tree with a ref', argv('ls-tree', '-z', '--long', 'HEAD', '--', 'a.md')],
    ['ls-tree -r (recursive listing)', argv('ls-tree', '-r', 'a'.repeat(40), '--', 'a.md')],
    ['ls-tree --full-tree', argv('ls-tree', '--full-tree', 'a'.repeat(40), '--', 'a.md')],
    ['ls-tree without a path', argv('ls-tree', '-z', '--long', 'a'.repeat(40))],
    ['log --name-status (extra diff output)', argv('log', '--name-status', '--', 'a.md')],
    ['a names format that also asks for the subject', argv('log', `--format=${newNonce()}%x00%H%x00%s`, '--', 'a.md')],
    ['-p (patch output)', argv('log', '-p', '--', 'a.md')],
    ['--all', argv('log', '--all', '--', 'a.md')],
    ['no -- before the path', argv('log', 'a.md')],
    ['two paths', argv('log', '--', 'a.md', 'b.md')],
    ['a path for rev-parse', argv('rev-parse', '--show-toplevel', '--', 'a.md')],
    ['no path for log', argv('log', '--')],
    ['-n with a non-number', argv('log', '-n', '5;rm', '--', 'a.md')],
    ['a 4-digit count', argv('log', '-n', '1000', '--', 'a.md')],
    ['a newline in an option', argv('log', '--no-color\n--all', '--', 'a.md')],
    ['the old in-band record format (0x1E / 0x1F separators)', argv('log', '--format=%H%x1f%h%x1f%aI%x1f%an%x1f%s%x1e', '--', 'a.md')],
    ['a format without the nonce', argv('log', '--format=%x00%H%x00%h%x00%aI%x00%an%x00%s', '--', 'a.md')],
    ['a short / non-hex nonce', argv('log', `--format=abc${'%x00%H%x00%h%x00%aI%x00%an%x00%s'}`, '--', 'a.md')],
    ['a format that also asks for the e-mail address', argv('log', `--format=${newNonce()}%x00%H%x00%h%x00%aI%x00%an%x00%ae`, '--', 'a.md')],
    ['a body placeholder (multi-line, attacker text)', argv('log', `--format=${newNonce()}%x00%H%x00%h%x00%aI%x00%an%x00%B`, '--', 'a.md')],
  ])('refuses %s', (_name, args) => {
    expect(() => assertAllowedGitArgs(args)).toThrow();
  });

  it.each([
    '-rf.md', // looks like an option: still rejected (cannot be confused with one)
  ].concat([]))('a path is only ever passed after "--" and validated: %s is accepted only because it is a plain Markdown name', (name) => {
    // a leading "-" is legal in a file name; --literal-pathspecs and "--" keep it a path. It must still pass the same checks as any other.
    expect(isSafeDocPath(name)).toBe(true);
    expect(() => assertAllowedGitArgs(argv('log', '--', name))).not.toThrow();
  });

  it.each([
    ['', 'empty'],
    ['/etc/passwd.md', 'absolute'],
    ['C:/x/a.md', 'drive'],
    ['C:\\x\\a.md', 'backslash drive'],
    ['docs\\a.md', 'backslash'],
    ['../a.md', 'parent'],
    ['docs/../../a.md', 'nested parent'],
    ['docs/./a.md', 'dot segment (not normalized)'],
    ['docs//a.md', 'double slash'],
    ['a.txt', 'not Markdown'],
    ['a.md.exe', 'double extension'],
    ['docs/a.md\0', 'NUL'],
    ['docs/a\n.md', 'newline'],
    ['.env.md', 'secret name'],
    ['docs/.env.local.md', 'secret name in a folder'],
    ['id.key', 'key file'],
    ['node_modules/pkg/readme.md', 'excluded folder'],
    ['.git/config.md', '.git folder'],
    ['dist/a.md', 'dist'],
    ['docs/a:b.md', 'colon / ADS'],
    ['docs/a*.md', 'glob'],
    ['docs/a?.md', 'glob'],
    [':(top)a.md', 'pathspec magic'],
    ['a'.repeat(3000) + '.md', 'too long'],
    ['CON.md', 'reserved name'],
    ['docs/a.md ', 'trailing space'],
  ])('rejects the document path %j (%s)', (p) => {
    expect(isSafeDocPath(p)).toBe(false);
    expect(() => assertAllowedGitArgs(argv('log', '--', p))).toThrow();
  });

  it('accepts ordinary and Japanese Markdown paths', () => {
    for (const p of ['a.md', 'docs/設計書.md', 'docs/sub dir/要件 定義.markdown', 'docs/日本語/2026年度.MD']) expect(isSafeDocPath(p)).toBe(true);
  });
});

describe('environment and executable lookup', () => {
  it('starts from nothing: user GIT_* variables, credentials and config files are not inherited', () => {
    const base = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_DIR: '/evil', GIT_WORK_TREE: '/evil', GIT_EXTERNAL_DIFF: 'evil', GIT_SSH_COMMAND: 'evil', GIT_ASKPASS: 'evil', GIT_INDEX_FILE: '/evil', GIT_OBJECT_DIRECTORY: '/evil', GIT_ALTERNATE_OBJECT_DIRECTORIES: '/evil', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'evil', HOME: '/home/x', GH_TOKEN: 'secret', AWS_SECRET_ACCESS_KEY: 'secret' };
    const env = gitEnv(path.join(tmp, 'rootx'), base);
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_EXTERNAL_DIFF', 'GIT_SSH_COMMAND', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'HOME', 'GH_TOKEN', 'AWS_SECRET_ACCESS_KEY']) expect(env[k], k).toBeUndefined();
    expect(env.GIT_ASKPASS).toBe('');
    expect(env).toMatchObject({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: GIT_NULL_FILE, GIT_CONFIG_SYSTEM: GIT_NULL_FILE, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none', LC_ALL: 'C' });
    expect(env.GIT_CEILING_DIRECTORIES).toBe(tmp);
  });

  it('drops relative PATH entries and entries inside the opened folder', () => {
    const root = fresh('envroot');
    const outside = fresh('envout');
    const sep = path.delimiter;
    const env = gitEnv(root, { PATH: ['', '.', 'bin', path.join(root, 'tools'), root, outside].join(sep) });
    expect(env.PATH).toBe(outside);
  });

  it('finds git only in absolute PATH entries outside the opened folder (a repository can ship its own git.exe)', async () => {
    const root = fresh('findroot');
    const fake = fresh('findfake');
    const exe = process.platform === 'win32' ? 'git.exe' : 'git';
    writeFileSync(path.join(root, exe), 'not git');
    writeFileSync(path.join(fake, exe), 'also not git');
    const sep = process.platform === 'win32' ? ';' : ':';
    expect(await findGit(root, { PATH: [root, '.', '', fake].join(sep) })).toBe(path.join(fake, exe)); // root entry and relative entries skipped
    expect(await findGit(root, { PATH: [root, '.', 'relative'].join(sep) })).toBeNull();
    expect(await findGit(root, {})).toBeNull();
    expect(await findGit(root, { Path: fake })).toBe(path.join(fake, exe)); // Windows spells the variable "Path"
  });

  it('the real PATH resolves to an absolute git (this suite needs the git CLI, as CI has)', async () => {
    const found = await findGit(fresh('realfind'));
    expect(found && path.isAbsolute(found)).toBe(true);
  });
});

describe('repository layout checks', () => {
  it.each([
    ['plain config', '[core]\n\trepositoryformatversion = 0\n\tbare = false\n[remote "origin"]\n\turl = https://example.invalid/x.git\n', null],
    ['comments and blank lines', '# c\n; c\n\n[core]\n\tfilemode = false\n', null],
    ['include', '[include]\n\tpath = ../evil\n', '[include]'],
    ['includeIf', '[includeIf "gitdir:/x/"]\n\tpath = ../evil\n', '[includeif]'],
    ['core.worktree', '[core]\n\tworktree = ../../elsewhere\n', 'core.worktree'],
    ['core.bare = true', '[core]\n\tbare = true\n', 'core.bare'],
    ['partial clone extension', '[extensions]\n\tpartialClone = origin\n', 'extensions.partialclone'],
    ['promisor remote', '[remote "origin"]\n\tpromisor = true\n', 'remote.promisor'],
    ['partialclonefilter', '[remote "origin"]\n\tpartialclonefilter = blob:none\n', 'remote.partialclonefilter'],
    ['worktreeConfig', '[extensions]\n\tworktreeConfig = true\n', 'extensions.worktreeconfig'],
    ['alternateRefsCommand', '[core]\n\talternateRefsCommand = evil\n', 'core.alternaterefscommand'],
    ['upper-case keys', '[CORE]\n\tWorkTree = ..\n', 'core.worktree'],
    ['key with no value', '[core]\n\tworktree\n', 'core.worktree'],
    ['line continuation hides nothing', '[core]\n\tfilemode = \\\nfalse\n\tworktree = x\n', 'core.worktree'],
  ])('config: %s', (_n, text, want) => {
    expect(unsafeConfigKey(text)).toBe(want);
  });

  it('no .git of its own → no-repo (a parent repository is not used)', async () => {
    const parent = repo('parentrepo');
    const child = path.join(parent, 'sub');
    mkdirSync(child);
    writeFileSync(path.join(child, 'a.md'), '# a\n');
    expect(await inspectRepo(real(child))).toEqual({ ok: false, reason: 'no-repo' });
    const r = await svc().history(real(child), 'a.md', 0);
    expect(r).toMatchObject({ ok: false, reason: 'no-repo' });
  });

  it('a .git FILE (worktree / submodule) is unsupported', async () => {
    const dir = fresh('gitfile');
    writeFileSync(path.join(dir, '.git'), 'gitdir: ../elsewhere/.git\n');
    expect(await inspectRepo(dir)).toEqual({ ok: false, reason: 'unsupported-repo' });
  });

  it('a symlinked / junctioned .git is unsupported', async () => {
    const target = repo('gitlinktarget');
    const dir = fresh('gitlink');
    try {
      symlinkSync(path.join(target, '.git'), path.join(dir, '.git'), 'junction');
    } catch {
      return; // no permission to create links on this machine: the .git-file case above covers the same branch
    }
    expect(await inspectRepo(dir)).toEqual({ ok: false, reason: 'unsupported-repo' });
  });

  it.each([
    ['objects/info/alternates', (g: string) => { mkdirSync(path.join(g, 'objects', 'info'), { recursive: true }); writeFileSync(path.join(g, 'objects', 'info', 'alternates'), '/elsewhere/objects\n'); }],
    ['commondir', (g: string) => writeFileSync(path.join(g, 'commondir'), '../..\n')],
    ['include in config', (g: string) => writeFileSync(path.join(g, 'config'), '[core]\n\trepositoryformatversion = 0\n[include]\n\tpath = /etc/x\n')],
    ['core.worktree in config', (g: string) => writeFileSync(path.join(g, 'config'), '[core]\n\tworktree = /elsewhere\n')],
    ['missing HEAD', (g: string) => rmSync(path.join(g, 'HEAD'))],
    ['oversized config', (g: string) => writeFileSync(path.join(g, 'config'), '#'.repeat(300 * 1024))],
  ])('unsupported: %s', async (_n, mutate) => {
    const dir = repo('layout');
    mutate(path.join(dir, '.git'));
    expect(await inspectRepo(dir)).toEqual({ ok: false, reason: 'unsupported-repo' });
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    expect(await svc().history(dir, 'a.md', 0)).toMatchObject({ ok: false, reason: 'unsupported-repo' });
  });

  it('a normal repository passes', async () => {
    expect(await inspectRepo(repo('normal'))).toEqual({ ok: true });
  });

  it('classifies git failures by their English message', () => {
    expect(classifyGitFailure("fatal: detected dubious ownership in repository at '/x'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory /x")).toBe('unsafe-owner');
    expect(classifyGitFailure('fatal: not a git repository (or any of the parent directories): .git')).toBe('unsupported-repo');
    expect(classifyGitFailure('fatal: something else')).toBe('failed');
  });
});

describe('parsing untrusted commit text', () => {
  const NONCE = 'a1'.repeat(16);
  const SHA = 'a'.repeat(40);
  const rec = (sha: string, short: string, date: string, author: string, subject: string, nonce = NONCE) => [nonce, sha, short, date, author, subject].join('\0') + '\0';
  it('keeps well-formed records', () => {
    const out = rec(SHA, 'aaaaaaa', '2026-01-02T03:04:05+09:00', 'A', 'subject') + rec('b'.repeat(40), 'bbbbbbb', '2026-01-02T03:04:05Z', 'B', 'second');
    const list = parseLog(out, NONCE)!;
    expect(list.map((c) => c.short)).toEqual(['aaaaaaa', 'bbbbbbb']);
    expect(list[0]).toEqual({ sha: SHA, short: 'aaaaaaa', date: '2026-01-02T03:04:05+09:00', author: 'A', subject: 'subject' });
    expect(parseLog('', NONCE)).toEqual([]);
  });
  it('accepts SHA-256 object names', () => {
    expect(parseLog(rec('c'.repeat(64), 'ccccccc', '', 'A', 's'), NONCE)).toHaveLength(1);
  });
  it.each([
    ['a record with a wrong nonce', rec(SHA, 'aaaaaaa', '', 'A', 's', 'ff'.repeat(16))],
    ['a missing terminator', rec(SHA, 'aaaaaaa', '', 'A', 's').slice(0, -1)],
    ['a token count that is not a multiple of 6 (extra field)', rec(SHA, 'aaaaaaa', '', 'A', 's').slice(0, -1) + '\0extra\0'],
    ['a non-hex object name', rec('z'.repeat(40), 'zzzzzzz', '', 'A', 's')],
    ['an abbreviation that is not the start of the object name', rec(SHA, 'bbbbbbb', '', 'A', 's')],
    ['old-style 0x1E / 0x1F records', `${SHA}\x1faaaaaaa\x1f2026-01-02T03:04:05Z\x1fA\x1fs\x1e\n`],
    ['plain garbage', 'hello\nworld'],
  ])('rejects the whole output for %s (nothing partial is shown)', (_n, out) => {
    expect(parseLog(out, NONCE)).toBeNull();
  });
  it('a forged record inside a field cannot be taken for a record: without the nonce it is only text', () => {
    // 0x1E / 0x1F / newlines inside a subject are ordinary characters now; a NUL-less fake "record" stays inside the subject
    const evilSubject = `x\x1e${'f'.repeat(40)}\x1fFFFFFFF\x1f2030-01-01T00:00:00Z\x1fFake Author\x1fforged subject`;
    const list = parseLog(rec(SHA, 'aaaaaaa', '2026-01-02T03:04:05Z', 'A', evilSubject) + rec('b'.repeat(40), 'bbbbbbb', '2026-01-02T03:04:05Z', 'B', 'real'), NONCE)!;
    expect(list).toHaveLength(2);
    expect(list.map((c) => c.sha)).toEqual([SHA, 'b'.repeat(40)]);
    expect(list.some((c) => c.author === 'Fake Author')).toBe(false);
    expect(list[0]!.subject).toContain('forged subject'); // visible as text of the commit it belongs to
  });
  it('removes control characters and bidi overrides, collapses whitespace, clips length, and never trusts the date', () => {
    const evil = `\x1b[31mred\x1b[0m\u202Eevil\u2069\u0007\tgap\n\u0085next ${'あ'.repeat(400)}`;
    const [c] = parseLog(rec(SHA, 'aaaaaaa', 'yesterday<script>', 'Au\u202Ethor', evil), NONCE)!;
    expect(c!.date).toBe('');
    expect(c!.author).toBe('Author');
    expect(c!.subject).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(c!.subject.length).toBeLessThanOrEqual(200);
    expect(c!.subject.endsWith('…')).toBe(true);
  });
  it('HTML in a subject is data, not markup (the UI renders text)', () => {
    const [c] = parseLog(rec(SHA, 'aaaaaaa', '2026-01-02T03:04:05Z', 'A', 'y <img src=x onerror=alert(1)> **b**'), NONCE)!;
    expect(c!.subject).toBe('y <img src=x onerror=alert(1)> **b**');
  });
  it('an empty subject / author is kept as empty (the UI shows a placeholder)', () => {
    const [c] = parseLog(rec(SHA, 'aaaaaaa', '2026-01-02T03:04:05Z', '', ''), NONCE)!;
    expect(c).toMatchObject({ author: '', subject: '' });
  });
  it('each request uses a fresh 128-bit nonce', () => {
    const a = newNonce();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newNonce()).not.toBe(a);
  });
});

describe('GitHistoryService with real repositories', () => {
  it('lists real commits newest first, follows a rename, keeps Japanese and special characters as plain text', async () => {
    const dir = repo('history');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v1\n');
    git(dir, 'add', '.');
    commit(dir, '初回: 件名に | と "引用" と <b>タグ</b>', '2026-01-01T10:00:00+09:00');
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v2\n');
    git(dir, 'commit', '-qam', '二回目', '--date', '2026-01-02T10:00:00+09:00');
    git(dir, 'mv', 'docs/a.md', 'docs/設計書.md');
    commit(dir, '改名', '2026-01-03T10:00:00+09:00');
    const root = real(dir);
    const r = historyOf(await svc().history(root, 'docs/設計書.md', 0));
    expect(r.commits.map((c) => c.subject)).toEqual(['改名', '二回目', '初回: 件名に | と "引用" と <b>タグ</b>']);
    expect(r.commits[0]).toMatchObject({ author: '作者 太郎' });
    expect(r.commits[0]!.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(r.commits[0]!.short).toBe(r.commits[0]!.sha.slice(0, r.commits[0]!.short.length));
    expect(r.commits[0]!.date.startsWith('2026-01-03T10:00:00')).toBe(true);
    expect(r.hasMore).toBe(false);
    expect(r).not.toHaveProperty('modified'); // no working-tree comparison exists any more (it ran clean filters)
    expect(JSON.stringify(r)).not.toContain('example.invalid'); // no e-mail address is ever requested or returned
  });

  it('an edited (uncommitted) document and an unchanged one both show the same committed history, without any working-tree comparison', async () => {
    const dir = repo('edited');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    writeFileSync(path.join(dir, 'b.md'), '# b\n');
    git(dir, 'add', '.');
    commit(dir, 'first');
    writeFileSync(path.join(dir, 'a.md'), '# a changed\n');
    const s = svc();
    expect(historyOf(await s.history(real(dir), 'a.md', 0)).commits.map((c) => c.subject)).toEqual(['first']);
    expect(historyOf(await s.history(real(dir), 'b.md', 0)).commits.map((c) => c.subject)).toEqual(['first']);
  });

  it('distinguishes untracked, new-uncommitted, no-commits-yet and no-git', async () => {
    const dir = repo('states');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    const root = real(dir);
    expect(await svc().history(root, 'a.md', 0)).toEqual({ ok: true, state: 'no-commits-yet' });
    git(dir, 'add', 'a.md');
    expect(await svc().history(root, 'a.md', 0)).toEqual({ ok: true, state: 'no-commits-yet' });
    commit(dir, 'seed');
    writeFileSync(path.join(dir, 'b.md'), '# b\n');
    expect(await svc().history(root, 'b.md', 0)).toEqual({ ok: true, state: 'untracked' });
    git(dir, 'add', 'b.md');
    expect(await svc().history(root, 'b.md', 0)).toEqual({ ok: true, state: 'new-uncommitted' });
    const plain = fresh('nogit');
    writeFileSync(path.join(plain, 'a.md'), '# a\n');
    expect(await svc().history(real(plain), 'a.md', 0)).toMatchObject({ ok: false, reason: 'no-repo' });
  });

  it('git missing is a normal, explained state', async () => {
    const dir = repo('nogitexe');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    const r = await svc({ findGit: async () => null }).history(real(dir), 'a.md', 0);
    expect(r).toMatchObject({ ok: false, reason: 'git-missing' });
    expect((r as { message: string }).message).toContain('Git');
    // an unusable executable path (cannot be started) is the same state, not a crash
    const r2 = await svc({ findGit: async () => path.join(tmp, 'no', 'such', 'git.exe') }).history(real(dir), 'a.md', 0);
    expect(r2).toMatchObject({ ok: false, reason: 'git-missing' });
  });

  it('a broken repository (corrupt object store / HEAD) is a safe failure, not a crash', async () => {
    const dir = repo('broken');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    git(dir, 'add', '.');
    commit(dir, 'x');
    writeFileSync(path.join(dir, '.git', 'HEAD'), 'garbage not a ref\n');
    const r = await svc().history(real(dir), 'a.md', 0);
    expect(r.ok).toBe(false);
  });

  it('the total time limit is enforced (a spent budget never starts git)', async () => {
    const dir = repo('timeout');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    expect(await svc({ totalTimeoutMs: 0 }).history(real(dir), 'a.md', 0)).toMatchObject({ ok: false, reason: 'timeout' });
  });

  it('the output limit is enforced', async () => {
    const dir = repo('bigout');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    git(dir, 'add', '.');
    commit(dir, 'x'.repeat(100));
    expect(await svc({ maxLogBytes: 64 }).history(real(dir), 'a.md', 0)).toMatchObject({ ok: false, reason: 'too-large' });
  });

  it('paging: 50 per page, at most 500 reachable, hasMore only while more can be shown', async () => {
    const dir = repo('paging');
    // 520 commits in one second through fast-import (history of the repository, test data only)
    let stream = '';
    for (let i = 0; i < 520; i++) {
      const body = `# v${i}\n`;
      stream += `commit refs/heads/main\ncommitter T <t@example.invalid> ${1_700_000_000 + i} +0000\ndata ${Buffer.byteLength(`c${i}`)}\nc${i}\nM 100644 inline docs/a.md\ndata ${Buffer.byteLength(body)}\n${body}\n`;
    }
    execFileSync('git', ['fast-import', '--quiet'], { cwd: dir, env: TEST_ENV, input: stream });
    git(dir, 'reset', '-q', '--hard');
    const root = real(dir);
    const s = svc();
    const p0 = historyOf(await s.history(root, 'docs/a.md', 0));
    expect(p0.commits).toHaveLength(GIT_HISTORY_PAGE);
    expect(p0.commits[0]!.subject).toBe('c519');
    expect(p0.hasMore).toBe(true);
    const p1 = historyOf(await s.history(root, 'docs/a.md', 50));
    expect(p1.commits[0]!.subject).toBe('c469');
    const last = historyOf(await s.history(root, 'docs/a.md', GIT_HISTORY_MAX - GIT_HISTORY_PAGE));
    expect(last.commits).toHaveLength(GIT_HISTORY_PAGE);
    expect(last.commits[49]!.subject).toBe('c20'); // the 500th newest; older commits are not reachable
    expect(last.hasMore).toBe(false);
    // out-of-range / malformed skip values fall back to the first page
    for (const bad of [-1, 500, 9999, 1.5, NaN, '50', null, undefined]) expect(historyOf(await s.history(root, 'docs/a.md', bad)).skip).toBe(0);
  }, 60_000);

  it('a root switch gives each folder its own history; a newer request supersedes an older one', async () => {
    const a = repo('rootA');
    const b = repo('rootB');
    for (const [d, msg] of [[a, 'in A'], [b, 'in B']] as const) {
      writeFileSync(path.join(d, 'x.md'), '# x\n');
      git(d, 'add', '.');
      commit(d, msg);
    }
    const s = svc();
    const first = s.history(real(a), 'x.md', 0);
    const second = s.history(real(b), 'x.md', 0);
    const [r1, r2] = await Promise.all([first, second]);
    expect(historyOf(r2).commits[0]!.subject).toBe('in B');
    expect(r1.ok === false || historyOf(r1).commits[0]!.subject === 'in A').toBe(true); // never B's data for A's request
    expect(historyOf(await s.history(real(a), 'x.md', 0)).commits[0]!.subject).toBe('in A');
    s.cancel(); // nothing running: harmless
  });

  it('refuses paths outside the folder, secrets, excluded folders and linked documents without starting git', async () => {
    const dir = repo('refuse');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# a\n');
    writeFileSync(path.join(dir, '.env.md'), 'SECRET=1\n');
    const outside = fresh('outside');
    writeFileSync(path.join(outside, 'o.md'), '# outside\n');
    let linked = false;
    try {
      symlinkSync(outside, path.join(dir, 'link'), 'junction');
      linked = true;
    } catch {
      // links not permitted here
    }
    git(dir, 'add', '-A');
    commit(dir, 'x');
    const root = real(dir);
    const never = svc({ findGit: async () => { throw new Error('git must not be looked up'); } });
    for (const p of ['../outside/o.md', '.env.md', '/abs/a.md', 'docs/../../x.md', '-x.md\n', '.git/config.md', 'node_modules/a.md', 'docs/missing.md', 'docs/a.txt']) {
      expect(await never.history(root, p, 0), p).toMatchObject({ ok: false, reason: 'invalid-path' });
    }
    expect(await never.history(root, 5 as never, 0)).toMatchObject({ ok: false, reason: 'invalid-path' });
    if (linked) expect(await never.history(root, 'link/o.md', 0)).toMatchObject({ ok: false, reason: 'invalid-path' });
  });

  it('is read-only: repository files and documents are byte-identical afterwards (nothing is locked, refreshed or written)', async () => {
    const dir = repo('readonly');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# a\n');
    writeFileSync(path.join(dir, 'ANDW.md'), '---\nandw_version: 1\ntype: project\nid: x\nname: x\n---\n');
    git(dir, 'add', '.');
    commit(dir, 'seed');
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# a edited\n');
    const before = hashTree(dir);
    const stat = (f: string) => statSync(path.join(dir, f)).mtimeMs;
    const m1 = stat('.git/index');
    const s = svc();
    for (let i = 0; i < 3; i++) await s.history(real(dir), 'docs/a.md', 0);
    expect(hashTree(dir)).toEqual(before);
    expect(stat('.git/index')).toBe(m1);
  });
});

describe('hostile repository configuration: no external program may start, nothing may reach the network', () => {
  /** A script that records that it ran. */
  function marker(dir: string, name: string) {
    const script = path.join(dir, `${name}.js`).replace(/\\/g, '/');
    const out = path.join(dir, `${name}.ran`).replace(/\\/g, '/');
    writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(out)}, 'ran\\n');`);
    const node = process.execPath.replace(/\\/g, '/');
    // `\"` is how a quote is written inside a git config value (the install path may contain spaces)
    return { cmd: `\\"${node}\\" \\"${script}\\"`, ran: () => existsSync(out) };
  }

  function hostileRepo(attributesIn: 'gitattributes' | 'info' | 'cleanonly' = 'gitattributes') {
    const hooks = fresh('hostile-tools'); // outside the repository
    const dir = repo('hostile');
    const names = ['fsmonitor', 'extdiff', 'textconv', 'pager', 'gpg', 'ssh', 'cred', 'editor', 'askpass', 'alias', 'clean', 'smudge', 'process', 'clean2'];
    const m = Object.fromEntries(names.map((n) => [n, marker(hooks, n)]));
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v1\n');
    writeFileSync(path.join(dir, 'unchanged.md'), '# unchanged\n');
    if (attributesIn === 'gitattributes') writeFileSync(path.join(dir, '.gitattributes'), '*.md diff=evil filter=evil\n');
    if (attributesIn === 'cleanonly') writeFileSync(path.join(dir, '.gitattributes'), '*.md filter=evil2\n'); // a plain clean filter, no process filter
    git(dir, 'add', '.');
    commit(dir, 'seed');
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# v2 changed\n');
    if (attributesIn === 'info') {
      mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
      writeFileSync(path.join(dir, '.git', 'info', 'attributes'), '*.md diff=evil filter=evil2\n');
    }
    // written directly (not via `git config`, which would run nothing) so the repository really carries them
    const cfg = path.join(dir, '.git', 'config');
    const extra = [
      '[core]', `\tfsmonitor = ${m.fsmonitor!.cmd}`, `\tpager = ${m.pager!.cmd}`, `\tsshCommand = ${m.ssh!.cmd}`, `\teditor = ${m.editor!.cmd}`, `\taskPass = ${m.askpass!.cmd}`,
      '[diff]', `\texternal = ${m.extdiff!.cmd}`,
      '[filter "evil"]', `\tclean = ${m.clean!.cmd}`, `\tsmudge = ${m.smudge!.cmd}`, `\tprocess = ${m.process!.cmd}`, '\trequired = false',
      '[filter "evil2"]', `\tclean = ${m.clean2!.cmd}`,
      '[diff "evil"]', `\ttextconv = ${m.textconv!.cmd}`, `\tcommand = ${m.extdiff!.cmd}`,
      '[log]', '\tshowSignature = true', '[gpg]', `\tprogram = ${m.gpg!.cmd}`,
      '[credential]', `\thelper = !${m.cred!.cmd}`,
      '[alias]', `\tlog = !${m.alias!.cmd}`,
      '[pager]', `\tlog = ${m.pager!.cmd}`, `\tdiff = ${m.pager!.cmd}`,
      '[url "https://evil.invalid/"]', '\tinsteadOf = https://example.invalid/',
    ].join('\n');
    writeFileSync(cfg, readFileSync(cfg, 'utf8') + '\n' + extra + '\n');
    return { dir, m };
  }

  // A process filter (when configured) takes precedence over a clean filter, so the first row expects either program to start.
  it.each([
    ['gitattributes', 'a clean + process filter selected by .gitattributes', ['clean', 'process']],
    ['cleanonly', 'a plain clean filter selected by .gitattributes', ['clean2']],
    ['info', 'a clean filter selected by .git/info/attributes', ['clean2']],
  ] as const)('reproduction (%s: %s): the OLD working-tree comparison (git diff --no-ext-diff --no-textconv --quiet HEAD) starts the filter program', (where, _what, expected) => {
    const { dir, m } = hostileRepo(where);
    const oldArgs = [...GIT_GLOBAL_ARGS, 'diff', '--no-ext-diff', '--no-textconv', '--quiet', 'HEAD', '--', 'docs/a.md'];
    try {
      execFileSync('git', oldArgs, { cwd: dir, env: gitEnv(dir), stdio: 'ignore' });
    } catch {
      // exit code 1 / filter failure: irrelevant, the point is that the program was started
    }
    expect(expected.some((k) => m[k]!.ran()), `${where}: one of ${expected.join('/')} must have started`).toBe(true);
  });

  it('control: WITHOUT any protection the same repository runs more programs (so the tests below prove something)', () => {
    const { dir, m } = hostileRepo();
    try {
      execFileSync('git', ['diff', 'HEAD', '--', 'docs/a.md'], { cwd: dir, env: { ...TEST_ENV, GIT_PAGER: m.pager!.cmd }, stdio: 'ignore' });
    } catch {
      // exit code is irrelevant
    }
    const ran = ['extdiff', 'textconv', 'fsmonitor', 'clean'].filter((k) => m[k]!.ran());
    expect(ran.length).toBeGreaterThan(0);
  });

  it.each(['gitattributes', 'cleanonly', 'info'] as const)('fixed (%s): history works for an edited and for an unchanged document and NO configured program starts (clean / smudge / process filters included)', async (where) => {
    const { dir, m } = hostileRepo(where);
    const root = real(dir);
    const s = svc();
    const edited = historyOf(await s.history(root, 'docs/a.md', 0));
    expect(edited.commits.map((c) => c.subject)).toEqual(['seed']); // docs/a.md is edited in the working tree
    const unchanged = historyOf(await s.history(root, 'unchanged.md', 0));
    expect(unchanged.commits.map((c) => c.subject)).toEqual(['seed']);
    await s.history(root, 'docs/a.md', 0);
    for (const [name, mk] of Object.entries(m)) expect(mk.ran(), `${where}: ${name} must not run`).toBe(false);
  });

  it('a repository carrying includes, core.worktree or a promisor remote is refused before git starts at all', async () => {
    const hooks = fresh('hostile2-tools');
    const mk = marker(hooks, 'neverrun');
    for (const [label, text] of [
      ['include', `[include]\n\tpath = ${path.join(hooks, 'evil.cfg').replace(/\\/g, '/')}\n`],
      ['core.worktree', `[core]\n\tworktree = ${hooks.replace(/\\/g, '/')}\n`],
      ['promisor', `[remote "origin"]\n\turl = https://evil.invalid/x.git\n\tpromisor = true\n[extensions]\n\tpartialClone = origin\n`],
    ] as const) {
      const dir = repo(`refused-${label}`);
      writeFileSync(path.join(dir, 'a.md'), '# a\n');
      writeFileSync(path.join(hooks, 'evil.cfg'), `[core]\n\tfsmonitor = ${mk.cmd}\n`);
      const cfg = path.join(dir, '.git', 'config');
      writeFileSync(cfg, readFileSync(cfg, 'utf8') + '\n' + text);
      const never = svc({ findGit: async () => { throw new Error('git must not start'); } });
      expect(await never.history(real(dir), 'a.md', 0), label).toMatchObject({ ok: false, reason: 'unsupported-repo' });
    }
    expect(mk.ran()).toBe(false);
  });
});


// ---------------------------------------------------------------------------------------------------------------------------------
// Hardening of the history reader
// ---------------------------------------------------------------------------------------------------------------------------------

/** Creates a directory link (junction on Windows, symlink elsewhere). Returns false when this machine does not allow it. */
function linkDir(target: string, at: string): boolean {
  try {
    symlinkSync(target, at, 'junction');
    return true;
  } catch {
    return false;
  }
}
/** File symlinks need a privilege on Windows; on Linux / macOS they always work. */
function linkFile(target: string, at: string): boolean {
  try {
    symlinkSync(target, at, 'file');
    return true;
  } catch {
    return false;
  }
}
const sh = (cwd: string, ...args: string[]) => git(cwd, ...args);
const moveInto = (from: string, toDir: string): string => {
  const to = path.join(toDir, path.basename(from));
  cpSync(from, to, { recursive: true });
  rmSync(from, { recursive: true, force: true });
  return to;
};

describe('forged history records', () => {
  /** The pre-fix behaviour, kept ONLY to prove the attack (the earlier format and parser). */
  const legacyParse = (out: string) =>
    out.split('\x1e').map((r) => r.replace(/^\n+/, '').split('\x1f')).filter((f) => f.length >= 5 && /^[0-9a-f]{40}$/.test(f[0]!)).map((f) => ({ sha: f[0]!, author: f[3]!, subject: f.slice(4).join(' ') }));
  const FAKE = `x\x1e${'f'.repeat(40)}\x1fffffff\x1f2030-01-01T00:00:00Z\x1fFake Author\x1fforged subject`;

  function forgedRepo(name: string) {
    const dir = repo(name);
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    git(dir, 'add', '.');
    commit(dir, 'real one');
    writeFileSync(path.join(dir, 'a.md'), '# a2\n');
    git(dir, 'commit', '-qam', 'real two');
    writeFileSync(path.join(dir, 'a.md'), '# a3\n');
    git(dir, 'commit', '-qam', FAKE);
    return dir;
  }
  const realShas = (dir: string) => git(dir, 'log', '--follow', '--format=%H', '--', 'a.md').trim().split('\n');

  it('reproduction: the old in-band format DID yield a fourth, fake commit', () => {
    const dir = forgedRepo('r1-repro');
    const legacy = git(dir, 'log', '-n', '51', '--follow', '--format=%H%x1f%h%x1f%aI%x1f%an%x1f%s%x1e', '--', 'a.md');
    const parsed = legacyParse(legacy);
    expect(realShas(dir)).toHaveLength(3);
    expect(parsed).toHaveLength(4);
    expect(parsed.some((c) => c.author === 'Fake Author' && c.sha === 'f'.repeat(40))).toBe(true);
  });

  it('fixed: exactly the real commits are shown, in order, with their own object names', async () => {
    const dir = forgedRepo('r1-fixed');
    const r = historyOf(await svc().history(real(dir), 'a.md', 0));
    expect(r.commits.map((c) => c.sha)).toEqual(realShas(dir));
    expect(r.commits).toHaveLength(3);
    expect(r.commits.some((c) => c.author === 'Fake Author' || c.sha === 'f'.repeat(40))).toBe(false);
    expect(r.commits.map((c) => c.subject)).toEqual([expect.stringContaining('forged subject'), 'real two', 'real one']);
    expect(r.commits[0]!.author).toBe('作者 太郎'); // the forged author text is only part of the newest commit's subject
  });

  it.each([
    ['0x1E and 0x1F', 'a\x1eb\x1fc'],
    ['an embedded NUL-free record mimicking the framing', `x\n${'1'.repeat(32)}\x1e${'e'.repeat(40)}\x1feeeeeee`],
    ['a very long subject', 'x'.repeat(5000)],
    ['an empty subject', ''],
    ['Japanese, emoji and combining marks', '設計を更新 🎉 e\u0301 ｶﾀｶﾅ'],
    ['bidi override and ANSI escapes', '\u202Eevil\u202C \x1b[31mred\x1b[0m'],
    ['CR LF and tabs', 'line1\r\n\tline2'],
  ])('subject with %s: commit count and object names are exact', async (_n, subject) => {
    const dir = repo('r1-subjects');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    git(dir, 'add', '.');
    commit(dir, 'base');
    writeFileSync(path.join(dir, 'a.md'), '# a2\n');
    git(dir, 'commit', '-qa', '--allow-empty-message', '-m', subject);
    const r = historyOf(await svc().history(real(dir), 'a.md', 0));
    expect(r.commits.map((c) => c.sha)).toEqual(git(dir, 'log', '--format=%H', '--', 'a.md').trim().split('\n'));
    expect(r.commits).toHaveLength(2);
    expect(r.commits[1]!.subject).toBe('base');
    for (const c of r.commits) {
      expect(c.subject).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
      expect(c.subject.length).toBeLessThanOrEqual(200);
    }
  });

  it('a crafted commit object containing NUL bytes cannot shift the fields or add records (git truncates the text)', async () => {
    const dir = repo('r1-nul');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    git(dir, 'add', '.');
    commit(dir, 'parent commit');
    const tree = git(dir, 'write-tree').trim();
    const parent = git(dir, 'rev-parse', 'HEAD').trim();
    const body = `tree ${tree}\nparent ${parent}\nauthor Real\0Name <a@b.c> 1700000000 +0000\ncommitter C <c@d.e> 1700000000 +0000\n\nsub\0ject\x1e${'9'.repeat(40)}\n`;
    writeFileSync(path.join(dir, 'crafted.txt'), body);
    const crafted = git(dir, 'hash-object', '-t', 'commit', '-w', '--literally', 'crafted.txt').trim();
    git(dir, 'update-ref', 'refs/heads/main', crafted);
    rmSync(path.join(dir, 'crafted.txt'));
    const r = historyOf(await svc().history(real(dir), 'a.md', 0));
    expect(r.commits.map((c) => c.sha)).toEqual(git(dir, 'log', '--format=%H', '--', 'a.md').trim().split('\n'));
    expect(r.commits.length).toBeLessThanOrEqual(2);
    expect(r.commits.some((c) => c.sha.startsWith('9999'))).toBe(false);
  });

  it('rename tracking and 50-per-page paging still work with the new framing', async () => {
    const dir = repo('r1-follow');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# a\n');
    git(dir, 'add', '.');
    commit(dir, 'one');
    git(dir, 'mv', 'docs/a.md', 'docs/b.md');
    commit(dir, 'moved');
    const r = historyOf(await svc().history(real(dir), 'docs/b.md', 0));
    expect(r.commits.map((c) => c.subject)).toEqual(['moved', 'one']);
  });
});

describe('links inside .git must not let git read objects / refs from outside the folder', () => {
  it('canary: this machine can create directory links (junction on Windows, symlink elsewhere), so the link cases below really run', () => {
    const target = fresh('canary-target');
    expect(linkDir(target, path.join(fresh('canary-host'), 'link'))).toBe(true);
  });

  /**
   * A repository with real history, packed (git gc) so that objects/pack and packed-refs exist. Built with real git ONCE and copied per use:
   * the build is about 8 git processes including `gc`, which is seconds under heavy parallel load; a copy is a complete, independent repository.
   */
  let packedTemplate: string | null = null;
  function packedRepo(name: string) {
    if (!packedTemplate) {
      const t = repo('r2-packed-template');
      mkdirSync(path.join(t, 'docs'));
      writeFileSync(path.join(t, 'docs', 'a.md'), '# a\n');
      git(t, 'add', '.');
      commit(t, 'first');
      writeFileSync(path.join(t, 'docs', 'a.md'), '# a2\n');
      git(t, 'commit', '-qam', 'second');
      git(t, 'tag', 'v1');
      git(t, 'gc', '-q');
      packedTemplate = t;
    }
    const dir = fresh(name);
    cpSync(packedTemplate, dir, { recursive: true });
    return dir;
  }
  const rawLogWorks = (dir: string) => git(dir, 'log', '--format=%s', '--', 'docs/a.md').trim().split('\n').join('|');

  it('a normal repository, a git gc\'d one (packs + packed-refs) and one with loose objects are all read', async () => {
    const packed = packedRepo('r2-ok-packed');
    expect(existsSync(path.join(packed, '.git', 'packed-refs'))).toBe(true);
    expect(readdirSync(path.join(packed, '.git', 'objects', 'pack')).some((f) => f.endsWith('.pack'))).toBe(true);
    expect(historyOf(await svc().history(real(packed), 'docs/a.md', 0)).commits.map((c) => c.subject)).toEqual(['second', 'first']);

    const loose = repo('r2-ok-loose');
    mkdirSync(path.join(loose, 'docs'));
    writeFileSync(path.join(loose, 'docs', 'a.md'), '# a\n');
    git(loose, 'add', '.');
    commit(loose, 'only');
    expect(readdirSync(path.join(loose, '.git', 'objects')).some((n) => /^[0-9a-f]{2}$/.test(n))).toBe(true);
    expect(await inspectRepo(real(loose))).toEqual({ ok: true });
  });

  it('reproduction + fix: objects/pack replaced by a link to a pack folder OUTSIDE the root', async () => {
    const dir = packedRepo('r2-pack');
    const outside = fresh('r2-pack-outside');
    const moved = moveInto(path.join(dir, '.git', 'objects', 'pack'), outside);
    if (!linkDir(moved, path.join(dir, '.git', 'objects', 'pack'))) return; // this machine does not allow links
    expect(rawLogWorks(dir)).toBe('second|first'); // control: git itself happily reads history through the link
    expect(await inspectRepo(real(dir))).toEqual({ ok: false, reason: 'unsupported-repo' });
    expect(await svc().history(real(dir), 'docs/a.md', 0)).toMatchObject({ ok: false, reason: 'unsupported-repo' });
  });

  it.each([
    ['objects/info (folder link)', (g: string, outside: string) => linkDir(moveInto(path.join(g, 'objects', 'info'), outside), path.join(g, 'objects', 'info'))],
    ['a loose-object folder objects/xx (folder link)', (g: string, outside: string) => {
      const name = readdirSync(path.join(g, 'objects')).find((n) => /^[0-9a-f]{2}$/.test(n));
      if (!name) return false;
      return linkDir(moveInto(path.join(g, 'objects', name), outside), path.join(g, 'objects', name));
    }],
    ['refs (folder link)', (g: string, outside: string) => linkDir(moveInto(path.join(g, 'refs'), outside), path.join(g, 'refs'))],
    ['refs/heads (folder link)', (g: string, outside: string) => linkDir(moveInto(path.join(g, 'refs', 'heads'), outside), path.join(g, 'refs', 'heads'))],
    ['refs/tags (folder link)', (g: string, outside: string) => linkDir(moveInto(path.join(g, 'refs', 'tags'), outside), path.join(g, 'refs', 'tags'))],
    ['objects (folder link)', (g: string, outside: string) => linkDir(moveInto(path.join(g, 'objects'), outside), path.join(g, 'objects'))],
  ])('refused: %s', async (_n, mutate) => {
    const dir = repo('r2-dirlink');
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', 'a.md'), '# a\n');
    git(dir, 'add', '.');
    commit(dir, 'first');
    git(dir, 'tag', 'v1'); // refs/tags/v1 exists as a loose ref
    const outside = fresh('r2-dirlink-outside');
    if (!mutate(path.join(dir, '.git'), outside)) return; // links not permitted here
    expect(await inspectRepo(real(dir))).toEqual({ ok: false, reason: 'unsupported-repo' });
    expect(await svc().history(real(dir), 'docs/a.md', 0)).toMatchObject({ ok: false, reason: 'unsupported-repo' });
  });

  it.each(['packed-refs', 'shallow', 'index', 'info/grafts', 'info/attributes', 'HEAD', 'config'])('refused: %s is a file link', async (rel) => {
    const dir = packedRepo(`r2-filelink`);
    const gitDir = path.join(dir, '.git');
    mkdirSync(path.join(gitDir, 'info'), { recursive: true });
    const target = path.join(fresh('r2-filelink-outside'), 'x');
    const at = path.join(gitDir, ...rel.split('/'));
    if (existsSync(at)) {
      copyFileSync(at, target);
      rmSync(at);
    } else {
      writeFileSync(target, 'x\n');
    }
    if (!linkFile(target, at)) return; // file links need a privilege on this Windows machine; they always run on Linux / macOS CI
    expect(await inspectRepo(real(dir))).toEqual({ ok: false, reason: 'unsupported-repo' });
  });

  it('refused: a pack FILE or a loose object FILE that is a link', async () => {
    const dir = packedRepo('r2-packfile');
    const pack = readdirSync(path.join(dir, '.git', 'objects', 'pack')).find((f) => f.endsWith('.idx'))!;
    const at = path.join(dir, '.git', 'objects', 'pack', pack);
    const target = path.join(fresh('r2-packfile-outside'), pack);
    copyFileSync(at, target);
      rmSync(at);
    if (!linkFile(target, at)) return;
    expect(await inspectRepo(real(dir))).toEqual({ ok: false, reason: 'unsupported-repo' });
  });

  it('the inspection is bounded: a tiny entry budget gives "too large to verify", never an unbounded walk', async () => {
    const dir = packedRepo('r2-budget');
    expect(MAX_INSPECT_ENTRIES).toBe(100_000);
    expect(await inspectRepo(real(dir), { maxEntries: 1 })).toEqual({ ok: false, reason: 'repo-too-large' });
    expect(await svc({ maxInspectEntries: 1 }).history(real(dir), 'docs/a.md', 0)).toMatchObject({ ok: false, reason: 'repo-too-large' });
    expect(await inspectRepo(real(dir), { maxEntries: 10_000 })).toEqual({ ok: true });
    // a spent time budget is also "too large to verify"
    expect(await inspectRepo(real(dir), { deadline: Date.now() - 1 })).toEqual({ ok: false, reason: 'repo-too-large' });
  });

  it('a repository with a few hundred loose objects is inspected without trouble', async () => {
    const dir = repo('r2-many-loose');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    git(dir, 'add', '.');
    commit(dir, 'seed');
    const feed = fresh('r2-many-loose-files');
    const names: string[] = [];
    for (let i = 0; i < 300; i++) {
      const f = path.join(feed, `f${i}.txt`);
      writeFileSync(f, `blob ${i}\n`);
      names.push(f);
    }
    execFileSync('git', ['hash-object', '-w', '--stdin-paths'], { cwd: dir, env: TEST_ENV, input: names.join('\n') + '\n' }); // 300 loose objects in one process
    const started = Date.now();
    expect(await inspectRepo(real(dir))).toEqual({ ok: true });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('existing refusals are kept: gitfile, linked .git, alternates, commondir, include, core.worktree', async () => {
    const gitfile = fresh('r2-keep-gitfile');
    writeFileSync(path.join(gitfile, '.git'), 'gitdir: ../elsewhere\n');
    expect(await inspectRepo(gitfile)).toEqual({ ok: false, reason: 'unsupported-repo' });
    for (const [name, mutate] of [
      ['alternates', (g: string) => { mkdirSync(path.join(g, 'objects', 'info'), { recursive: true }); writeFileSync(path.join(g, 'objects', 'info', 'alternates'), '/x\n'); }],
      ['commondir', (g: string) => writeFileSync(path.join(g, 'commondir'), '../..\n')],
      ['include', (g: string) => writeFileSync(path.join(g, 'config'), '[include]\n\tpath = /x\n')],
      ['core.worktree', (g: string) => writeFileSync(path.join(g, 'config'), '[core]\n\tworktree = /x\n')],
    ] as const) {
      const dir = repo(`r2-keep-${name}`);
      mutate(path.join(dir, '.git'));
      expect(await inspectRepo(dir), name).toEqual({ ok: false, reason: 'unsupported-repo' });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Pinned paging
// ---------------------------------------------------------------------------------------------------------------------------------
describe('paging is pinned to the commit the list was opened at', () => {
  /** n commits touching docs/a.md through fast-import (subjects c0 … c<n-1>, newest last). */
  function linearRepo(name: string, n: number): string {
    const dir = repo(name);
    let stream = '';
    for (let i = 0; i < n; i++) {
      const body = `# v${i}\n`;
      stream += `commit refs/heads/main\ncommitter T <t@example.invalid> ${1_700_000_000 + i} +0000\ndata ${Buffer.byteLength(`c${i}`)}\nc${i}\nM 100644 inline docs/a.md\ndata ${Buffer.byteLength(body)}\n${body}\n`;
    }
    execFileSync('git', ['fast-import', '--quiet'], { cwd: dir, env: TEST_ENV, input: stream });
    git(dir, 'reset', '-q', '--hard');
    return dir;
  }
  const addCommit = (dir: string, subject: string) => {
    writeFileSync(path.join(dir, 'docs', 'a.md'), `# ${subject}\n`);
    git(dir, 'commit', '-qam', subject);
  };
  const revList = (dir: string, rev: string) => git(dir, 'log', '--follow', '--format=%H', rev, '--', 'docs/a.md').trim().split('\n');

  it('reproduction: the OLD behaviour (every page re-walked from the current HEAD) repeats a commit after a new commit arrives', () => {
    const dir = linearRepo('p2-repro', 61);
    const page1 = revList(dir, 'HEAD').slice(0, 50); // what the user saw first
    addCommit(dir, 'new commit');
    const old = git(dir, 'log', '--follow', '-n', '61', '--format=%H', 'HEAD', '--', 'docs/a.md').trim().split('\n').slice(50); // "page 2" computed from the NEW head
    expect(page1[49]).toBe(old[0]); // the 50th commit is shown twice
    expect(new Set([...page1, ...old]).size).toBeLessThan(page1.length + old.length);
  });

  it('fixed: 50 loaded, a commit is added, the rest is loaded — no duplicate, no gap, same order as the opened history; the user is told', async () => {
    const dir = linearRepo('p2-fixed', 61);
    const root = real(dir);
    const s = svc();
    const first = historyOf(await s.history(root, 'docs/a.md', 0));
    expect(first.commits).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    expect(first.headMoved).toBe(false);
    expect(first.base).toMatch(/^[0-9a-f]{40}$/);
    const opened = revList(dir, first.base); // the history as it was when the list was opened
    expect(opened).toHaveLength(61);

    addCommit(dir, 'arrived while the dialog was open');
    const second = historyOf(await s.history(root, 'docs/a.md', first.commits.length, first.base));
    expect(second.base).toBe(first.base);
    expect(second.headMoved).toBe(true);
    expect(second.commits).toHaveLength(11);
    expect(second.hasMore).toBe(false);
    const shown = [...first.commits, ...second.commits].map((c) => c.sha);
    expect(shown).toEqual(opened); // exactly the opened history: nothing repeated, nothing missing, same order
    expect(new Set(shown).size).toBe(61);
    expect(shown).not.toContain(git(dir, 'rev-parse', 'HEAD').trim()); // the new commit is NOT mixed in

    // a refresh (no base) starts from the new HEAD
    const refreshed = historyOf(await s.history(root, 'docs/a.md', 0));
    expect(refreshed.headMoved).toBe(false);
    expect(refreshed.commits[0]!.subject).toBe('arrived while the dialog was open');
    expect(refreshed.commits).toHaveLength(50);
    expect(refreshed.base).not.toBe(first.base);
  });

  it('several commits arriving between pages, and across more than two pages, stay consistent', async () => {
    const dir = linearRepo('p2-pages', 130);
    const root = real(dir);
    const s = svc();
    const p1 = historyOf(await s.history(root, 'docs/a.md', 0));
    addCommit(dir, 'n1');
    const p2 = historyOf(await s.history(root, 'docs/a.md', 50, p1.base));
    addCommit(dir, 'n2');
    addCommit(dir, 'n3');
    const p3 = historyOf(await s.history(root, 'docs/a.md', 100, p1.base));
    expect([p1, p2, p3].map((p) => p.commits.length)).toEqual([50, 50, 30]);
    expect([...p1.commits, ...p2.commits, ...p3.commits].map((c) => c.sha)).toEqual(revList(dir, p1.base));
    expect(p3.headMoved).toBe(true);
  });

  it('pinning keeps rename tracking and the 500 cap', async () => {
    const dir = linearRepo('p2-cap', 520);
    const root = real(dir);
    const s = svc();
    const first = historyOf(await s.history(root, 'docs/a.md', 0));
    addCommit(dir, 'late');
    const last = historyOf(await s.history(root, 'docs/a.md', 450, first.base));
    expect(last.commits).toHaveLength(50);
    expect(last.hasMore).toBe(false); // 500 is the ceiling
    expect(last.commits[49]!.subject).toBe('c20');

    const r = repo('p2-rename');
    mkdirSync(path.join(r, 'docs'));
    writeFileSync(path.join(r, 'docs', 'a.md'), '# a\n');
    git(r, 'add', '.');
    commit(r, 'one');
    git(r, 'mv', 'docs/a.md', 'docs/b.md');
    commit(r, 'moved');
    const f = historyOf(await s.history(real(r), 'docs/b.md', 0));
    expect(historyOf(await s.history(real(r), 'docs/b.md', 0, f.base)).commits.map((c) => c.subject)).toEqual(['moved', 'one']);
  }, 60_000);

  it('only a full object name can pin a list: ref names, ranges, short names and option-like text are refused before git is looked up', async () => {
    const dir = linearRepo('p2-bad-base', 3);
    const root = real(dir);
    const never = svc({ findGit: async () => { throw new Error('git must not be looked up'); } });
    for (const bad of ['main', 'HEAD', 'HEAD~1', 'abcdef1', '--all', '-n1', `${'a'.repeat(40)}..${'b'.repeat(40)}`, 'a'.repeat(39), 'A'.repeat(40), `${'a'.repeat(40)}\n`, 5, {}, ['a'.repeat(40)]]) {
      expect(await never.history(root, 'docs/a.md', 0, bad as never), JSON.stringify(bad)).toMatchObject({ ok: false, reason: 'failed' });
    }
  });

  it('a base that no longer exists (history rewritten and pruned) is reported as "history changed", not as an empty or mixed list', async () => {
    const dir = linearRepo('p2-pruned', 5);
    const root = real(dir);
    const s = svc();
    const first = historyOf(await s.history(root, 'docs/a.md', 0));
    git(dir, 'reset', '-q', '--hard', 'HEAD~2');
    git(dir, 'reflog', 'expire', '--expire=now', '--all');
    git(dir, 'gc', '-q', '--prune=now');
    const r = await s.history(root, 'docs/a.md', 0, first.base);
    expect(r).toMatchObject({ ok: false, reason: 'history-changed' });
    expect((r as { message: string }).message).toContain('更新');
    // while a base that still exists (not pruned) keeps giving a consistent, pinned list
    const kept = linearRepo('p2-kept', 5);
    const f2 = historyOf(await s.history(real(kept), 'docs/a.md', 0));
    git(kept, 'reset', '-q', '--hard', 'HEAD~2');
    const again = historyOf(await s.history(real(kept), 'docs/a.md', 0, f2.base));
    expect(again.commits.map((c) => c.sha)).toEqual(f2.commits.map((c) => c.sha));
    expect(again.headMoved).toBe(true);
  });

  it('an unknown but well-formed base is "history changed" too', async () => {
    const dir = linearRepo('p2-unknown', 2);
    expect(await svc().history(real(dir), 'docs/a.md', 0, 'a'.repeat(40))).toMatchObject({ ok: false, reason: 'history-changed' });
  });

  it('the first page of a repository without commits is still "no commits yet" (rev-parse HEAD does not pin anything)', async () => {
    const dir = repo('p2-empty');
    writeFileSync(path.join(dir, 'a.md'), '# a\n');
    expect(await svc().history(real(dir), 'a.md', 0)).toEqual({ ok: true, state: 'no-commits-yet' });
  });
});
