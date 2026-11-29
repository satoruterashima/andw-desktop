/**
 * The text of two versions of one document, for the diff view. No Electron imports.
 *
 * Safety model (docs/20, ADR-041):
 *  - Past versions come from the Git OBJECT DATABASE only: `ls-tree` names a commit's entry, `cat-file blob <object name>` prints its bytes.
 *    Neither reads the working tree, applies filters / textconv, or starts a program chosen by the repository (the allow-list in git-history.ts
 *    has no `diff` / `show` / `status`, and `cat-file` accepts only `blob <full object name>`). Nothing is fetched.
 *  - The file name inside each commit is NOT taken from the caller: it is resolved from `git log --follow --name-only` walked from the pinned
 *    `base` of the history list the commit was picked from. A name that is not a safe document name, an entry that is not a regular file
 *    (symlink, submodule, folder), a blob that is binary / not UTF-8 / larger than 2 MiB are refused with a reason.
 *  - The current version is read with the same root-confined reader as the document view, twice, and refused if it changed in between.
 *  - Everything runs inside the single exclusive git queue of GitHistoryService (one process at a time, 5 s in total, newer request aborts older).
 */
import { Buffer } from 'node:buffer';
import { newNonce, logNamesFormat, GitHistoryService, GIT_GLOBAL_ARGS, MAX_SMALL_BYTES, OBJECT_NAME, classifyGitFailure, documentIsPlainFile, isSafeDocPath, run, type RepoContext } from './git-history';
import { readMarkdownBytesInsideRoot } from './safe-fs';
import type { SnapshotService } from './snapshot-service';
import { GIT_HISTORY_MAX, GIT_UNAVAILABLE_MESSAGES } from '../shared/git-history';
import { DIFF_LIMITS } from '../shared/text-diff';
import { VERSION_MESSAGES, type FetchedVersion, type VersionRef, type VersionsRequest, type VersionsResult, type VersionsUnavailable } from '../shared/versions';

const MAX_NAMES_BYTES = 768 * 1024;

const messageOf = (reason: VersionsUnavailable): string => (reason in VERSION_MESSAGES ? VERSION_MESSAGES[reason as keyof typeof VERSION_MESSAGES] : GIT_UNAVAILABLE_MESSAGES[reason as keyof typeof GIT_UNAVAILABLE_MESSAGES]);
const fail = (reason: VersionsUnavailable, side?: 'from' | 'to'): Extract<VersionsResult, { ok: false }> => ({ ok: false, reason, message: messageOf(reason), ...(side ? { side } : {}) });

/** A fetched version plus its RAW bytes (main process only; the bytes never cross IPC: the restore hashes and writes exactly these). */
export type RawVersion = FetchedVersion & { bytes: Buffer };
type Read = { ok: true; version: RawVersion } | { ok: false; reason: VersionsUnavailable };

/** Anything that can produce the text of one version. Local snapshots add a `snapshot` reader here; the diff does not change. */
export interface VersionReader {
  kind: VersionRef['kind'];
  read(ref: VersionRef, env: ReaderEnv): Promise<Read>;
}
interface ReaderEnv {
  realRoot: string;
  /** Current path of the document. */
  rel: string;
  maxBytes: number;
  readCurrent: typeof readMarkdownBytesInsideRoot;
  snapshots: SnapshotService | null;
  repo: RepoContext | null;
  /** commit → file name at that commit (git only). */
  names: Map<string, string>;
}

const hasBom = (bytes: Buffer): boolean => bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;

/** UTF-8 text without NUL bytes; a leading BOM is dropped (and reported separately by the caller) so that it never shows up as a line difference. */
export function decodeText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return null;
  }
}

/** `<mode> SP <type> SP <object> SP <size> TAB <name>` as printed by `ls-tree -z --long`. */
const LS_TREE = /^(\d{6}) ([a-z]+) ([0-9a-f]{40}(?:[0-9a-f]{24})?) +(\d+|-)\t([\s\S]*)$/;

const gitReader: VersionReader = {
  kind: 'git',
  async read(ref, env) {
    if (ref.kind !== 'git' || !env.repo) return { ok: false, reason: 'invalid-request' };
    const name = env.names.get(ref.sha);
    if (name === undefined) return { ok: false, reason: 'version-not-found' };
    if (!isSafeDocPath(name)) return { ok: false, reason: 'not-a-document' };
    const G = GIT_GLOBAL_ARGS;
    const ls = await run([...G, 'ls-tree', '-z', '--long', ref.sha, '--', name], { ...env.repo, maxBytes: MAX_SMALL_BYTES });
    if (ls.kind === 'error') return { ok: false, reason: ls.reason };
    if (ls.code !== 0) return { ok: false, reason: /bad object|not a valid object|not a tree/i.test(ls.stderr) ? 'version-not-found' : classifyGitFailure(ls.stderr) };
    const entries = ls.stdout.split('\0').filter((e) => e !== '');
    if (entries.length === 0) return { ok: false, reason: 'missing-at-commit' };
    if (entries.length > 1) return { ok: false, reason: 'not-a-document' };
    const m = LS_TREE.exec(entries[0]!);
    if (!m || m[5] !== name) return { ok: false, reason: 'not-a-document' };
    const [, mode, type, object, sizeText] = m as unknown as [string, string, string, string, string];
    if ((mode !== '100644' && mode !== '100755') || type !== 'blob') return { ok: false, reason: 'not-a-document' }; // 120000 symlink, 160000 submodule, 040000 folder …
    const size = Number(sizeText);
    if (!Number.isSafeInteger(size)) return { ok: false, reason: 'not-a-document' };
    if (size > env.maxBytes) return { ok: false, reason: 'version-too-large' };
    const cat = await run([...G, 'cat-file', 'blob', object], { ...env.repo, maxBytes: env.maxBytes + 1024 });
    if (cat.kind === 'error') return { ok: false, reason: cat.reason === 'too-large' ? 'version-too-large' : cat.reason };
    if (cat.code !== 0 || cat.stdoutBytes.length !== size) return { ok: false, reason: 'failed' };
    const text = decodeText(cat.stdoutBytes);
    if (text === null) return { ok: false, reason: 'not-text' };
    return { ok: true, version: { ref, path: name, text, size, bom: hasBom(cat.stdoutBytes), bytes: cat.stdoutBytes } };
  },
};

const currentReader: VersionReader = {
  kind: 'current',
  async read(ref, env) {
    if (ref.kind !== 'current') return { ok: false, reason: 'invalid-request' };
    if (!(await documentIsPlainFile(env.realRoot, env.rel))) return { ok: false, reason: 'current-unavailable' };
    // The BYTES are what gets validated: the file is read raw (size checked before reading), compared with a second raw read, and only then decoded
    // strictly. Decoding first would have replaced invalid sequences with U+FFFD and hidden the problem.
    const first = await env.readCurrent(env.realRoot, env.rel, env.maxBytes);
    if (!first.ok) return { ok: false, reason: first.code === 'too-large' ? 'version-too-large' : 'current-unavailable' };
    const second = await env.readCurrent(env.realRoot, env.rel, env.maxBytes);
    if (!second.ok) return { ok: false, reason: second.code === 'too-large' ? 'changed-during-read' : 'current-unavailable' };
    if (!first.bytes.equals(second.bytes) || first.mtimeMs !== second.mtimeMs || first.size !== second.size) return { ok: false, reason: 'changed-during-read' };
    if (!(await documentIsPlainFile(env.realRoot, env.rel))) return { ok: false, reason: 'changed-during-read' }; // turned into a link meanwhile
    const text = decodeText(first.bytes);
    if (text === null) return { ok: false, reason: 'not-text' };
    return { ok: true, version: { ref, path: env.rel, text, size: first.size, bom: hasBom(first.bytes), bytes: first.bytes } };
  },
};

/**
 * A local snapshot. Needs no Git and no base. The id is only ever looked up in THIS document's own index (`rootKey` of the opened folder +
 * the document path), so another document's or another folder's version cannot be named; a missing / damaged stored text is reported, not shown.
 */
const snapshotReader: VersionReader = {
  kind: 'snapshot',
  async read(ref, env) {
    if (ref.kind !== 'snapshot' || !env.snapshots) return { ok: false, reason: 'unsupported-ref' };
    const r = await env.snapshots.readVersion(env.realRoot, env.rel, ref.id);
    if (!r.ok) return { ok: false, reason: r.reason === 'snapshot-corrupt' ? 'snapshot-corrupt' : r.reason === 'not-text' ? 'not-text' : r.reason === 'invalid-path' ? 'invalid-request' : 'version-not-found' };
    if (r.size > env.maxBytes) return { ok: false, reason: 'version-too-large' };
    return { ok: true, version: { ref, path: env.rel, text: r.text, size: r.size, bom: r.bom, bytes: r.bytes } };
  },
};

const READERS: Record<string, VersionReader> = { git: gitReader, current: currentReader, snapshot: snapshotReader };

/** The file name of the document in every commit of its followed history, as git itself reports it (renames included). */
async function resolveNames(repo: RepoContext, rel: string, base: string): Promise<{ ok: true; names: Map<string, string> } | { ok: false; reason: VersionsUnavailable }> {
  const nonce = newNonce();
  const log = await run([...GIT_GLOBAL_ARGS, 'log', '-n', String(GIT_HISTORY_MAX + 1), '-z', '--follow', '--no-color', '--no-ext-diff', '--no-textconv', '--encoding=UTF-8', '--name-only', logNamesFormat(nonce), base, '--', rel], { ...repo, maxBytes: MAX_NAMES_BYTES });
  if (log.kind === 'error') return { ok: false, reason: log.reason };
  if (log.code !== 0) return { ok: false, reason: /bad object|unknown revision|not a valid object|bad revision|not a commit|ambiguous argument/i.test(log.stderr) ? 'history-changed' : classifyGitFailure(log.stderr) };
  const tokens = log.stdout.split('\0');
  if (tokens.pop() !== '') return { ok: false, reason: 'failed' };
  if (tokens.length % 3 !== 0) return { ok: false, reason: 'failed' };
  const names = new Map<string, string>();
  for (let i = 0; i < tokens.length; i += 3) {
    const [mark, sha, withBreak] = [tokens[i]!, tokens[i + 1]!, tokens[i + 2]!];
    if (mark !== nonce || !OBJECT_NAME.test(sha) || !withBreak.startsWith('\n')) return { ok: false, reason: 'failed' };
    if (!names.has(sha)) names.set(sha, withBreak.slice(1));
  }
  return { ok: true, names };
}

function parseRef(value: unknown): VersionRef | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { kind?: unknown; sha?: unknown; id?: unknown };
  if (v.kind === 'current') return { kind: 'current' };
  if (v.kind === 'git' && typeof v.sha === 'string' && OBJECT_NAME.test(v.sha)) return { kind: 'git', sha: v.sha };
  if (v.kind === 'snapshot' && typeof v.id === 'string' && /^[0-9a-f]{32}$/.test(v.id)) return { kind: 'snapshot', id: v.id };
  return null;
}

export interface VersionServiceOptions {
  /** Test seam. */
  maxBytes?: number;
  /** Local snapshots. Without it a snapshot version is refused as unsupported. */
  snapshots?: SnapshotService;
  /** Test seam: replaces the reader of the current file (to simulate a file that changes between the two reads). */
  readCurrent?: typeof readMarkdownBytesInsideRoot;
}

export type RawResult = { ok: true; from: RawVersion; to: RawVersion } | Extract<VersionsResult, { ok: false }>;

export class VersionService {
  constructor(
    private readonly git: GitHistoryService,
    private readonly options: VersionServiceOptions = {},
  ) {}

  /** Joins the app-wide git queue: a newer request (or a folder switch) aborts this one. */
  versions(realRoot: string, request: unknown): Promise<VersionsResult> {
    return this.git.exclusive(async (signal) => {
      const r = await this.load(realRoot, request, signal);
      if (!r.ok) return r;
      const { bytes: _a, ...from } = r.from; // the bytes stay in the main process
      const { bytes: _b, ...to } = r.to;
      return { ok: true, from, to } as VersionsResult;
    }, () => fail('failed')).catch(() => fail('failed'));
  }

  /** The two versions WITH their raw bytes, for the restore (the comparison never needed them). Same queue, same checks as `versions`. */
  fetchRaw(realRoot: string, request: unknown): Promise<RawResult> {
    return this.git.exclusive((signal) => this.load(realRoot, request, signal), () => fail('failed') as RawResult).catch(() => fail('failed') as RawResult);
  }

  private async load(realRoot: string, requestIn: unknown, signal: AbortSignal): Promise<RawResult> {
    const r = requestIn && typeof requestIn === 'object' ? (requestIn as Partial<Record<keyof VersionsRequest, unknown>>) : {};
    const from = parseRef(r.from);
    const to = parseRef(r.to);
    if (typeof r.path !== 'string' || !from || !to) return fail('invalid-request');
    // The pinned `base` is a Git notion: required only when a Git version is asked for; never invented for local versions. If one is given it must be well-formed.
    const needsGit = from.kind === 'git' || to.kind === 'git';
    const baseGiven = r.base !== undefined && r.base !== null;
    if ((needsGit || baseGiven) && (typeof r.base !== 'string' || !OBJECT_NAME.test(r.base))) return fail('invalid-request');
    const snapshots = this.options.snapshots ?? null;
    const unsupported = !READERS[from.kind] || (from.kind === 'snapshot' && !snapshots) ? 'from' : !READERS[to.kind] || (to.kind === 'snapshot' && !snapshots) ? 'to' : null;
    if (unsupported) return fail('unsupported-ref', unsupported);
    const rel = r.path;
    const maxBytes = this.options.maxBytes ?? DIFF_LIMITS.maxBytes;

    let repo: RepoContext | null = null;
    let names = new Map<string, string>();
    if (needsGit) {
      const opened = await this.git.openRepo(realRoot, rel, r.base as string, signal);
      if (!opened.ok) return fail(opened.reason);
      repo = opened.ctx;
      const resolved = await resolveNames(repo, rel, r.base as string);
      if (!resolved.ok) return fail(resolved.reason);
      names = resolved.names;
    } else if (!isSafeDocPath(rel)) {
      return fail('invalid-request');
    }

    const env: ReaderEnv = { realRoot, rel, maxBytes, readCurrent: this.options.readCurrent ?? readMarkdownBytesInsideRoot, snapshots, repo, names };
    const a = await READERS[from.kind]!.read(from, env);
    if (!a.ok) return fail(a.reason, 'from');
    if (signal.aborted) return fail('failed');
    const b = await READERS[to.kind]!.read(to, env);
    if (!b.ok) return fail(b.reason, 'to');
    if (signal.aborted) return fail('failed');
    return { ok: true, from: a.version, to: b.version };
  }
}
