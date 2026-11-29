/**
 * Read-only Git history of one Markdown document. No Electron imports (exercised directly by tests).
 *
 * Safety model (ADR-040):
 *  - `git` is started with execFile (shell:false), by an ABSOLUTE path resolved from PATH entries that are absolute and outside the opened
 *    folder, with an argument ARRAY that must match a fixed allow-list (global options + one of 4 read-only sub-commands + fixed options).
 *    User-controlled text is only ever the document path (validated, placed after `--`), never a command string.
 *  - The environment is built from scratch (no inherited GIT_* variables); system / global config are switched off; the repository's own
 *    config is scanned first and a layout that could reach outside the folder (include, core.worktree, alternates, gitfile, partial clone …)
 *    is refused instead of being trusted. `git rev-parse --show-toplevel` must equal the opened folder.
 *  - Hard limits: 5 s in total, bounded output, 50 commits per page / 500 in total, one git process at a time (a newer request aborts the older).
 *  - Nothing here changes a repository, a Git setting, the Markdown source or ANDW.md; no network (protocol.allow=never, no lazy fetch).
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import { GIT_HISTORY_MAX, GIT_HISTORY_PAGE, GIT_UNAVAILABLE_MESSAGES, type GitCommitEntry, type GitHistoryResult, type GitHistoryUnavailable } from '../shared/git-history';
import { validateRelativePath } from '../shared/relative-path';
import { EXCLUDED_DIRS } from './scan';
import { MARKDOWN_EXTENSIONS, isInsideRoot } from './safe-fs';

export const GIT_TOTAL_TIMEOUT_MS = 5000;
const MAX_LOG_BYTES = 768 * 1024;
export const MAX_SMALL_BYTES = 64 * 1024;
const MAX_CONFIG_BYTES = 256 * 1024;

// ---- argument policy (allow-list) -------------------------------------------------------------------------------------------------

/** Options that go BEFORE the sub-command. Fixed, in this exact order; the runner refuses any argv that does not start with them. */
export const GIT_GLOBAL_ARGS: readonly string[] = [
  '--no-pager',
  '--no-optional-locks',
  '--literal-pathspecs',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.quotepath=false',
  '-c', 'core.pager=cat',
  '-c', 'log.showSignature=false',
  '-c', 'log.mailmap=false',
  '-c', 'protocol.allow=never',
];

/**
 * Record framing for `git log`. Author and subject are attacker-controlled text, so NOTHING in the output may be
 * parsed by looking for a separator that text could contain:
 *  - `-z` ends each record with NUL and every field is separated by NUL. Git prints commit text as a C string, so a NUL can never be part
 *    of a field (a crafted NUL truncates the text instead of shifting the fields);
 *  - every record starts with a random 128-bit nonce chosen per request, which no commit could have known when it was created, so even a
 *    forged-looking record cannot be mistaken for the start of a real one;
 *  - the parser demands exactly 6 tokens per record, the nonce first, and a hex object name second. The shown SHA is the `%H` placeholder
 *    of an enumerated commit, never text found inside another commit's message.
 * No e-mail address is requested.
 */
export const LOG_FIELDS = '%x00%H%x00%h%x00%aI%x00%an%x00%s';
export const logFormat = (nonce: string): string => `--format=${nonce}${LOG_FIELDS}`;
const LOG_FORMAT_PATTERN = /^--format=[0-9a-f]{32}%x00%H%x00%h%x00%aI%x00%an%x00%s$/;
/** Only the object name per commit (the file name follows via --name-only). Nothing but a nonce and `%H` is requested. */
export const logNamesFormat = (nonce: string): string => `--format=${nonce}%x00%H`;
const LOG_NAMES_FORMAT_PATTERN = /^--format=[0-9a-f]{32}%x00%H$/;
export const newNonce = (): string => randomBytes(16).toString('hex');

interface SubcommandPolicy {
  /** Tokens allowed before `--` (exact patterns). */
  options: RegExp[];
  /** Exactly one path after `--`. */
  path: boolean;
}
/** A full object name: the only revision a request can name (never a ref name, range or option-like text). */
export const OBJECT_NAME = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * Sub-commands are limited to the ones that read the object database / index and NEVER the working tree: `diff`, `status`, `add`,
 * `ls-files -m/-o` … compare the working-tree file with the repository and therefore run the repository's clean / process filters
 * (`filter.<name>.clean` selected by .gitattributes or .git/info/attributes) — an external program chosen by the repository
 * `--no-ext-diff` / `--no-textconv` do not stop that. So there is no `diff` here, and no working-tree comparison.
 */
export const GIT_SUBCOMMANDS: Readonly<Record<string, SubcommandPolicy>> = {
  'rev-parse': { options: [/^--show-toplevel$/, /^--verify$/, /^HEAD$/], path: false },
  log: { options: [/^-n$/, /^\d{1,3}$/, /^-z$/, /^--follow$/, /^--no-color$/, /^--no-ext-diff$/, /^--no-textconv$/, /^--encoding=UTF-8$/, /^--name-only$/, LOG_FORMAT_PATTERN, LOG_NAMES_FORMAT_PATTERN, OBJECT_NAME], path: true },
  'ls-files': { options: [/^-z$/, /^--stage$/], path: true },
  // Past versions. Both read the OBJECT DATABASE only (no working tree, no filters, no textconv): `ls-tree` names the entry of a commit
  // (mode / type / object name / size) and `cat-file blob <object>` prints that blob's raw bytes. Neither accepts --textconv / --filters here.
  'ls-tree': { options: [/^-z$/, /^--long$/, OBJECT_NAME], path: true },
  'cat-file': { options: [/^blob$/, OBJECT_NAME], path: false },
};

export class GitArgError extends Error {}

/** Throws unless `args` is exactly: global options, one allow-listed sub-command, its fixed options, and (if the sub-command takes one) `-- <valid path>`. */
export function assertAllowedGitArgs(args: readonly string[]): void {
  for (let i = 0; i < GIT_GLOBAL_ARGS.length; i++) if (args[i] !== GIT_GLOBAL_ARGS[i]) throw new GitArgError('global options');
  const rest = args.slice(GIT_GLOBAL_ARGS.length);
  const sub = rest[0];
  const policy = sub !== undefined && Object.hasOwn(GIT_SUBCOMMANDS, sub) ? GIT_SUBCOMMANDS[sub] : undefined;
  if (!sub || !policy) throw new GitArgError('sub-command');
  const dd = rest.indexOf('--');
  const opts = rest.slice(1, dd === -1 ? undefined : dd);
  for (const token of opts) {
    if (/[\0\r\n]/.test(token) || !policy.options.some((re) => re.test(token))) throw new GitArgError(`option ${token.slice(0, 20)}`);
  }
  if (policy.path) {
    if (dd === -1 || rest.length !== dd + 2) throw new GitArgError('path');
    if (!isSafeDocPath(rest[dd + 1] ?? '')) throw new GitArgError('path value');
  } else if (dd !== -1) {
    throw new GitArgError('unexpected --');
  }
}

// ---- paths ---------------------------------------------------------------------------------------------------------------------------

const SENSITIVE_NAME = /^\.env|\.(pem|key|p12|pfx)$/i;

/** A root-relative document path git may be asked about: normalized, Markdown, no excluded folder, no secret-looking name, no `"<>|*?`. */
export function isSafeDocPath(rel: string): boolean {
  const checked = validateRelativePath(rel);
  if (!checked.ok || checked.normalized !== rel) return false;
  if (/["<>|*?]/.test(rel)) return false;
  const segments = rel.split('/');
  if (!MARKDOWN_EXTENSIONS.includes(path.extname(segments[segments.length - 1]!).toLowerCase())) return false;
  return segments.every((s) => !EXCLUDED_DIRS.has(s.toLowerCase()) && !SENSITIVE_NAME.test(s));
}

/** The document must be a regular file reached without any link (symlink / junction) on the way. */
export async function documentIsPlainFile(realRoot: string, rel: string): Promise<boolean> {
  let current = realRoot;
  const parts = rel.split('/');
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]!);
    let st;
    try {
      st = await fs.lstat(current);
    } catch {
      return false;
    }
    if (st.isSymbolicLink()) return false;
    if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return false;
  }
  return isInsideRoot(realRoot, current);
}

// ---- repository layout check -------------------------------------------------------------------------------------------------------

/** Config keys / sections that make a repository unsafe (or impossible) to read faithfully from inside the opened folder. */
export function unsafeConfigKey(configText: string): string | null {
  let section = '';
  let pending = '';
  for (const raw of configText.split(/\r?\n/)) {
    const line = (pending + raw).trim();
    if (line.endsWith('\\')) {
      pending = line.slice(0, -1);
      continue;
    }
    pending = '';
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const header = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"(.*)")?\s*\]/.exec(line);
    if (header) {
      section = header[1]!.toLowerCase();
      const sub = (header[2] ?? '').toLowerCase();
      if (section === 'include' || section === 'includeif') return `[${section}]`;
      if (section === 'remote' && /\bpromisor\b/.test(sub)) return 'remote.promisor';
      continue;
    }
    const key = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=|$)/.exec(line)?.[1]?.toLowerCase();
    if (!key) continue;
    const full = `${section}.${key}`;
    if (full === 'core.worktree' || full === 'core.bare' || full === 'core.alternaterefscommand') {
      if (full === 'core.bare' && /=\s*(false|no|off|0)\s*$/i.test(line)) continue;
      return full;
    }
    if (full === 'extensions.partialclone' || full === 'extensions.worktreeconfig' || full === 'extensions.refstorage') return full;
    if (section === 'remote' && (key === 'promisor' || key === 'partialclonefilter')) return `remote.${key}`;
  }
  return null;
}

export type RepoInspection = { ok: true } | { ok: false; reason: Extract<GitHistoryUnavailable, 'no-repo' | 'unsupported-repo' | 'repo-too-large'> };

/** Upper bound on directory entries examined under objects/ and refs/ (a packed or gc'd repository has a few hundred; loose-object-heavy ones more). */
export const MAX_INSPECT_ENTRIES = 100_000;
const MAX_INSPECT_MS = 2000;

type WalkResult = 'ok' | 'unsafe' | 'limit';

/**
 * Walks a git-managed directory (bounded: depth, entry count, time) and refuses the first symbolic link / junction / special file.
 * Dirent types come from the directory listing itself (no extra stat per entry), so this stays cheap even for large object stores.
 * Git follows such links when it reads objects and refs, which would let a repository serve history from outside the opened folder.
 */
async function walkGitDir(dir: string, depth: number, budget: { left: number; deadline: number }): Promise<WalkResult> {
  if (depth < 0) return 'limit';
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'ok' : 'unsafe';
  }
  for (const entry of entries) {
    if (--budget.left < 0 || Date.now() > budget.deadline) return 'limit';
    if (entry.isSymbolicLink()) return 'unsafe'; // symlink on POSIX, symlink or junction on Windows
    if (entry.isDirectory()) {
      const inner = await walkGitDir(path.join(dir, entry.name), depth - 1, budget);
      if (inner !== 'ok') return inner;
    } else if (!entry.isFile()) {
      return 'unsafe'; // socket, fifo, device …
    }
  }
  return 'ok';
}

/**
 * `.git` must be a real directory directly inside the opened folder, with plain HEAD / config / objects / refs and nothing that points elsewhere:
 *  - no gitfile, link, `commondir`, `objects/info/alternates`, config include / core.worktree / partial clone (see unsafeConfigKey);
 *  - no link anywhere under `objects/` (loose-object folders, `pack/`, `info/`, commit-graph) or `refs/` — walked with the limits above —
 *    and none among the single files git reads for history (HEAD, config, index, packed-refs, shallow, info/grafts, info/attributes …).
 * What this does NOT guarantee: it is a check made before git starts. A process that can write inside the folder could replace something
 * afterwards (TOCTOU); the check is a layout gate, not a sandbox.
 */
export async function inspectRepo(realRoot: string, options: { deadline?: number; maxEntries?: number } = {}): Promise<RepoInspection> {
  const gitDir = path.join(realRoot, '.git');
  let st;
  try {
    st = await fs.lstat(gitDir);
  } catch {
    return { ok: false, reason: 'no-repo' };
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, reason: 'unsupported-repo' }; // a gitfile (worktree / submodule) or a link
  const need: Array<[string, 'file' | 'dir']> = [['HEAD', 'file'], ['config', 'file'], ['objects', 'dir'], ['refs', 'dir']];
  for (const [name, kind] of need) {
    try {
      const s = await fs.lstat(path.join(gitDir, name));
      if (s.isSymbolicLink() || (kind === 'file' ? !s.isFile() : !s.isDirectory())) return { ok: false, reason: 'unsupported-repo' };
    } catch {
      return { ok: false, reason: 'unsupported-repo' };
    }
  }
  for (const rel of ['objects/info/alternates', 'commondir']) {
    try {
      await fs.lstat(path.join(gitDir, ...rel.split('/')));
      return { ok: false, reason: 'unsupported-repo' };
    } catch {
      // absent: good
    }
  }
  // Single files / folders git reads for history: when present they must be what they claim to be (not links).
  for (const [rel, kind] of [['index', 'file'], ['packed-refs', 'file'], ['shallow', 'file'], ['info', 'dir'], ['info/grafts', 'file'], ['info/attributes', 'file'], ['info/sparse-checkout', 'file']] as const) {
    try {
      const s = await fs.lstat(path.join(gitDir, ...rel.split('/')));
      if (s.isSymbolicLink() || (kind === 'file' ? !s.isFile() : !s.isDirectory())) return { ok: false, reason: 'unsupported-repo' };
    } catch {
      // absent: good
    }
  }
  const budget = { left: options.maxEntries ?? MAX_INSPECT_ENTRIES, deadline: options.deadline ?? Date.now() + MAX_INSPECT_MS };
  for (const [sub, depth] of [['objects', 3], ['refs', 16]] as const) {
    const walked = await walkGitDir(path.join(gitDir, sub), depth, budget);
    if (walked === 'unsafe') return { ok: false, reason: 'unsupported-repo' };
    if (walked === 'limit') return { ok: false, reason: 'repo-too-large' };
  }
  let text: string;
  try {
    const handle = await fs.open(path.join(gitDir, 'config'), 'r');
    try {
      const buf = Buffer.alloc(MAX_CONFIG_BYTES + 1);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      if (bytesRead > MAX_CONFIG_BYTES) return { ok: false, reason: 'unsupported-repo' };
      text = buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    return { ok: false, reason: 'unsupported-repo' };
  }
  return unsafeConfigKey(text) ? { ok: false, reason: 'unsupported-repo' } : { ok: true };
}

// ---- git executable & environment -------------------------------------------------------------------------------------------------

/** First `git` (git.exe on Windows) in an ABSOLUTE PATH entry that is not inside the opened folder (a repository can ship its own git.exe). */
export async function findGit(realRoot: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  const dirs = (pathKey ? (env[pathKey] ?? '') : '').split(platform === 'win32' ? ';' : ':');
  const exe = platform === 'win32' ? 'git.exe' : 'git';
  for (const raw of dirs) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !path.isAbsolute(dir) || isInsideRoot(realRoot, dir)) continue;
    const candidate = path.join(dir, exe);
    try {
      const st = await fs.stat(candidate);
      if (st.isFile()) return candidate;
    } catch {
      // not here
    }
  }
  return null;
}

/** "No file" as git understands it: Node's os.devNull on Windows (`\\.\nul`) is rejected by Git for Windows ("unable to access"). */
export const GIT_NULL_FILE = process.platform === 'win32' ? 'NUL' : '/dev/null';

/** A from-scratch environment: nothing of the user's GIT_* variables, config files or credentials is inherited. */
export function gitEnv(realRoot: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'windir', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT']) if (base[key] !== undefined) env[key] = base[key];
  const pathKey = Object.keys(base).find((k) => k.toLowerCase() === 'path');
  if (pathKey) env.PATH = (base[pathKey] ?? '').split(path.delimiter).filter((d) => d && path.isAbsolute(d) && !isInsideRoot(realRoot, d)).join(path.delimiter);
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: GIT_NULL_FILE,
    GIT_CONFIG_SYSTEM: GIT_NULL_FILE,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    GIT_ASKPASS: '',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: 'none',
    GIT_CEILING_DIRECTORIES: path.dirname(realRoot),
    LC_ALL: 'C',
    LANGUAGE: 'C',
  });
  return env;
}

// ---- running git ------------------------------------------------------------------------------------------------------------------

/** Everything one git invocation needs (the folder, the executable, the clean environment, the shared deadline and cancellation). */
export interface RepoContext {
  gitPath: string;
  realRoot: string;
  signal: AbortSignal;
  deadline: number;
  env: NodeJS.ProcessEnv;
}

export interface RunOptions {
  gitPath: string;
  realRoot: string;
  signal: AbortSignal;
  deadline: number;
  maxBytes: number;
  env?: NodeJS.ProcessEnv;
}
export type RunResult = { kind: 'done'; code: number; stdout: string; stdoutBytes: Buffer; stderr: string } | { kind: 'error'; reason: GitHistoryUnavailable };

export function run(args: readonly string[], o: RunOptions): Promise<RunResult> {
  assertAllowedGitArgs(args); // throws GitArgError: a programming error, never user-reachable input
  const remaining = o.deadline - Date.now();
  if (remaining <= 0) return Promise.resolve({ kind: 'error', reason: 'timeout' });
  return new Promise((resolve) => {
    execFile(
      o.gitPath,
      [...args],
      { cwd: o.realRoot, env: o.env ?? gitEnv(o.realRoot), shell: false, windowsHide: true, timeout: remaining, killSignal: 'SIGKILL', maxBuffer: o.maxBytes, encoding: 'buffer', signal: o.signal },
      (error, stdout, stderr) => {
        const err = error as unknown as { name?: string; code?: number | string; killed?: boolean; signal?: string } | null;
        const bytes = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? ''), 'utf8');
        const out = bytes.toString('utf8');
        const errText = (Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '')).slice(0, 2000);
        if (!err) return resolve({ kind: 'done', code: 0, stdout: out, stdoutBytes: bytes, stderr: errText });
        if (err.name === 'AbortError' || err.code === 'ABORT_ERR') return resolve({ kind: 'error', reason: 'failed' });
        if (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'EPERM') return resolve({ kind: 'error', reason: 'git-missing' });
        if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ kind: 'error', reason: 'too-large' });
        if (err.killed || err.signal === 'SIGKILL') return resolve({ kind: 'error', reason: 'timeout' });
        if (typeof err.code === 'number') return resolve({ kind: 'done', code: err.code, stdout: out, stdoutBytes: bytes, stderr: errText });
        return resolve({ kind: 'error', reason: 'failed' });
      },
    );
  });
}

export const normalizeForCompare = (p: string): string => {
  const slashed = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
};

// ---- parsing --------------------------------------------------------------------------------------------------------------------------

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g; // C0/C1 controls and bidi overrides
const clip = (s: string, n: number): string => {
  const clean = s.replace(CONTROL, '').replace(/\s+/g, ' ').trim();
  return clean.length > n ? `${clean.slice(0, n - 1)}…` : clean;
};

/**
 * Parses the output of `log -z <logFormat(nonce)>`. Returns null (reject everything) unless the output has exactly the expected shape:
 * a multiple of 6 NUL-separated tokens, each record starting with `nonce`, a full hex object name and a hex abbreviation.
 * Text fields are cleaned and clipped (untrusted input).
 */
export function parseLog(output: string, nonce: string): GitCommitEntry[] | null {
  if (output === '') return [];
  const tokens = output.split('\0');
  if (tokens.pop() !== '') return null; // the last record must be NUL-terminated
  if (tokens.length % 6 !== 0) return null;
  const commits: GitCommitEntry[] = [];
  for (let i = 0; i < tokens.length; i += 6) {
    const [mark, sha, short, date, author, subject] = tokens.slice(i, i + 6) as [string, string, string, string, string, string];
    if (mark !== nonce || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) || !/^[0-9a-f]{4,64}$/.test(short) || !sha.startsWith(short)) return null;
    commits.push({
      sha,
      short,
      date: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(date) ? date : '',
      author: clip(author, 80),
      subject: clip(subject, 200),
    });
  }
  return commits;
}

// ---- service --------------------------------------------------------------------------------------------------------------------------

export interface GitHistoryOptions {
  /** Test seam: replaces the PATH search. */
  findGit?: (realRoot: string) => Promise<string | null>;
  totalTimeoutMs?: number;
  /** Test seam: output cap of the `log` call. */
  maxLogBytes?: number;
  /** Test seam: entry budget of the repository inspection. */
  maxInspectEntries?: number;
  env?: (realRoot: string) => NodeJS.ProcessEnv;
}

/** Maps a failed git invocation's stderr to a reason (messages are forced to English by LC_ALL=C). */
export function classifyGitFailure(stderr: string): GitHistoryUnavailable {
  if (/dubious ownership|safe\.directory/i.test(stderr)) return 'unsafe-owner';
  if (/not a git repository|unknown repository extension|unsupported/i.test(stderr)) return 'unsupported-repo';
  return 'failed';
}

export const fail = (reason: GitHistoryUnavailable): GitHistoryResult => ({ ok: false, reason, message: GIT_UNAVAILABLE_MESSAGES[reason] });

export class GitHistoryService {
  private current: AbortController | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: GitHistoryOptions = {}) {}

  /** Aborts whatever is running (folder closed / switched). */
  cancel(): void {
    this.current?.abort();
  }

  /**
   * Runs `job` when no other git work is running; a newer request aborts the older one. Every git call of the app (history, versions) goes through
   * here, so at most one git process runs at a time.
   */
  exclusive<T>(job: (signal: AbortSignal) => Promise<T>, superseded: () => T): Promise<T> {
    this.current?.abort();
    const controller = new AbortController();
    this.current = controller;
    const run = this.tail.then(() => job(controller.signal));
    this.tail = run.catch(() => undefined);
    return run.then((result) => (controller.signal.aborted && this.current !== controller ? superseded() : result));
  }

  /** A newer request aborts the older one; at most one git process runs at a time. */
  history(realRoot: string, rel: unknown, skip: unknown, base?: unknown): Promise<GitHistoryResult> {
    return this.exclusive((signal) => this.load(realRoot, rel, skip, base, signal), () => fail('failed')).catch(() => fail('failed'));
  }

  /** The checks every git call needs: document path, optional pinned base, repository layout, git executable, environment, top level. */
  async openRepo(realRoot: string, rel: unknown, baseIn: unknown, signal: AbortSignal): Promise<{ ok: true; ctx: RepoContext } | { ok: false; reason: GitHistoryUnavailable }> {
    if (typeof rel !== 'string' || !isSafeDocPath(rel)) return { ok: false, reason: 'invalid-path' };
    // Only a full object name can pin the list; anything else (ref names, ranges, option-like text) is refused before git is even looked up.
    if (baseIn !== undefined && baseIn !== null && (typeof baseIn !== 'string' || !OBJECT_NAME.test(baseIn))) return { ok: false, reason: 'failed' };
    if (signal.aborted) return { ok: false, reason: 'failed' };
    if (!(await documentIsPlainFile(realRoot, rel))) return { ok: false, reason: 'invalid-path' };
    const deadline = Date.now() + (this.options.totalTimeoutMs ?? GIT_TOTAL_TIMEOUT_MS);
    const repo = await inspectRepo(realRoot, { deadline: Math.min(deadline, Date.now() + MAX_INSPECT_MS), ...(this.options.maxInspectEntries !== undefined ? { maxEntries: this.options.maxInspectEntries } : {}) });
    if (!repo.ok) return { ok: false, reason: repo.reason === 'repo-too-large' && Date.now() >= deadline ? 'timeout' : repo.reason };
    const gitPath = await (this.options.findGit ?? ((r: string) => findGit(r)))(realRoot);
    if (!gitPath) return { ok: false, reason: 'git-missing' };
    const env = (this.options.env ?? gitEnv)(realRoot);
    const ctx: RepoContext = { gitPath, realRoot, signal, deadline, env };
    const top = await run([...GIT_GLOBAL_ARGS, 'rev-parse', '--show-toplevel'], { ...ctx, maxBytes: MAX_SMALL_BYTES });
    if (top.kind === 'error') return { ok: false, reason: top.reason };
    if (top.code !== 0) return { ok: false, reason: classifyGitFailure(top.stderr) === 'unsafe-owner' ? 'unsafe-owner' : 'unsupported-repo' };
    if (normalizeForCompare(top.stdout.trim()) !== normalizeForCompare(realRoot)) return { ok: false, reason: 'unsupported-repo' };
    return { ok: true, ctx };
  }

  private async load(realRoot: string, rel: unknown, skipIn: unknown, baseIn: unknown, signal: AbortSignal): Promise<GitHistoryResult> {
    const skip = typeof skipIn === 'number' && Number.isInteger(skipIn) && skipIn >= 0 && skipIn < GIT_HISTORY_MAX ? skipIn : 0;
    const opened = await this.openRepo(realRoot, rel, baseIn, signal);
    if (!opened.ok) return fail(opened.reason);
    const { gitPath, deadline, env } = opened.ctx;
    const rel_ = rel as string;
    const base = { gitPath, realRoot, signal, deadline, env };
    const G = GIT_GLOBAL_ARGS;

    // The list is walked from ONE pinned commit: the HEAD at the first page, sent back by the caller for the next pages. A commit that is added
    // meanwhile therefore cannot shift, repeat or drop entries between pages; the caller is only told that HEAD has moved.
    const headRun = await run([...G, 'rev-parse', '--verify', 'HEAD'], { ...base, maxBytes: MAX_SMALL_BYTES });
    if (headRun.kind === 'error') return fail(headRun.reason);
    if (headRun.code !== 0) {
      if (/Needed a single revision|does not have any commits yet|bad default revision|unknown revision|ambiguous argument 'HEAD'/i.test(headRun.stderr)) return { ok: true, state: 'no-commits-yet' };
      return fail(classifyGitFailure(headRun.stderr));
    }
    const head = headRun.stdout.trim();
    if (!OBJECT_NAME.test(head)) return fail('failed');
    const pinned = typeof baseIn === 'string' ? baseIn : head;

    // One call for the whole window [0, skip + page + 1): `--follow` does not combine with `--skip`.
    const count = Math.min(skip + GIT_HISTORY_PAGE + 1, GIT_HISTORY_MAX + 1);
    const nonce = newNonce();
    const log = await run([...G, 'log', '-n', String(count), '-z', '--follow', '--no-color', '--no-ext-diff', '--no-textconv', '--encoding=UTF-8', logFormat(nonce), pinned, '--', rel_], { ...base, maxBytes: this.options.maxLogBytes ?? MAX_LOG_BYTES });
    if (log.kind === 'error') return fail(log.reason);
    if (log.code !== 0) {
      if (pinned !== head && /bad object|unknown revision|not a valid object|bad revision|not a commit|ambiguous argument/i.test(log.stderr)) return fail('history-changed');
      return fail(classifyGitFailure(log.stderr));
    }
    const all = parseLog(log.stdout, nonce);
    if (all === null) return fail('failed'); // not the shape we asked for: show nothing rather than something forged

    if (all.length === 0) {
      const ls = await run([...G, 'ls-files', '-z', '--stage', '--', rel_], { ...base, maxBytes: MAX_SMALL_BYTES });
      if (ls.kind === 'error') return fail(ls.reason);
      return { ok: true, state: ls.code === 0 && ls.stdout.length > 0 ? 'new-uncommitted' : 'untracked' };
    }

    const page = all.slice(skip, skip + GIT_HISTORY_PAGE);
    const hasMore = all.length > skip + GIT_HISTORY_PAGE && skip + GIT_HISTORY_PAGE < GIT_HISTORY_MAX;
    return { ok: true, state: 'history', commits: page, skip, hasMore: page.length === 0 ? false : hasMore, base: pinned, headMoved: pinned !== head };
  }
}
