/**
 * Typed IPC contract between preload (renderer side) and main.
 * Keep this surface minimal: every channel is validated in src/main/ipc.ts.
 */
import type { RootKind, RootSnapshot, SetupStatus } from './model';
import type { SetupMode } from './setup-prompt';
import type { SetupDraft, SetupDraftDocument } from './setup-create';
import type { RootMetadata } from './metadata';
import type { AppSettings, ResolvedTheme, SettingsPatch } from './settings';
import type { ExportResult, HtmlExportRequest, PdfExportRequest } from './export';
import type { GitHistoryRequest, GitHistoryResult } from './git-history';
import type { VersionsRequest, VersionsResult } from './versions';
import type { SnapshotCaptureRequest, SnapshotCaptureResult, SnapshotClearRequest, SnapshotClearResult, SnapshotConfigureRequest, SnapshotConfigureResult, SnapshotListRequest, SnapshotListResult, SnapshotStatus } from './snapshots';
import type { RestoreApplyRequest, RestoreApplyResult, RestorePrepareRequest, RestorePrepareResult } from './restore';

export const IPC = {
  openFolder: 'andw:open-folder',
  reloadRoot: 'andw:reload-root',
  readDocument: 'andw:read-document',
  readImage: 'andw:read-image',
  getSettings: 'andw:get-settings',
  updateSettings: 'andw:update-settings',
  copySetupInstructions: 'andw:copy-setup-instructions',
  setupPrepare: 'andw:setup-prepare',
  setupCommit: 'andw:setup-commit',
  setupCancel: 'andw:setup-cancel',
  setupAddPrepare: 'andw:setup-add-prepare',
  setupAddCommit: 'andw:setup-add-commit',
  setupAddCancel: 'andw:setup-add-cancel',
  copyText: 'andw:copy-text',
  openExternal: 'andw:open-external',
  reportAppearance: 'andw:report-appearance',
  getMetadata: 'andw:get-metadata',
  setMetadata: 'andw:set-metadata',
  checkLinks: 'andw:check-links',
  exportPdf: 'andw:export-pdf',
  exportHtml: 'andw:export-html',
  rootChanged: 'andw:root-changed',
  gitHistory: 'andw:git-history',
  gitVersions: 'andw:git-versions',
  snapshotStatus: 'andw:snapshot-status',
  snapshotConfigure: 'andw:snapshot-configure',
  snapshotCapture: 'andw:snapshot-capture',
  snapshotList: 'andw:snapshot-list',
  snapshotClear: 'andw:snapshot-clear',
  restorePrepare: 'andw:restore-prepare',
  restoreApply: 'andw:restore-apply',
} as const;

export type OpenFolderResult =
  | { status: 'canceled' }
  /** A folder dialog is already open for this window: nothing was started. */
  | { status: 'busy' }
  | { status: 'opened'; snapshot: RootSnapshot }
  | { status: 'error'; message: string };

export type ReloadRootResult = { ok: true; snapshot: RootSnapshot } | { ok: false; message: string };

export type ReadErrorCode = 'unknown-root' | 'invalid-path' | 'not-found' | 'outside-root' | 'not-markdown' | 'too-large' | 'read-failed';

export type ReadDocumentResult =
  | { ok: true; path: string; content: string; size: number; modifiedAt: string }
  | { ok: false; path: string; code: ReadErrorCode; message: string };

export type ReadImageErrorCode = 'unknown-root' | 'invalid-path' | 'not-found' | 'outside-root' | 'not-supported' | 'too-large' | 'read-failed';

export type ReadImageResult =
  | { ok: true; dataUrl: string }
  | { ok: false; code: ReadImageErrorCode; message: string };

/** Result of checking one bare relative path found in a document (ADR-028). */
export type LinkCheckState = 'ok' | 'missing' | 'blocked' | 'not-document';
export interface LinkCheckResult {
  /** The candidate exactly as it appears in the text. */
  text: string;
  state: LinkCheckState;
  /** Root-relative normalized path when resolvable. */
  path?: string;
  /** What `path` is when state is ok (default: a Markdown document). A folder is only reported for a candidate that ends with "/". */
  kind?: 'document' | 'folder';
  /** Japanese reason shown on hover for non-ok states. */
  reason?: string;
}
export const MAX_LINK_CHECKS = 200;

/** What the screen showed for a target. Main compares it with a fresh read and copies nothing when anything differs. */
export interface SetupExpectation {
  status: SetupStatus;
  kind: RootKind;
  dirPath: string;
  definitionPath: string;
  fingerprint: string;
}

export type CopySetupResult =
  | { ok: true; mode: SetupMode }
  | { ok: false; code: 'unknown-root' | 'invalid-target' | 'target-not-found' | 'unavailable' | 'stale' | 'copy-failed'; message: string; status?: SetupStatus; /** Which aspects changed (safe labels only). */ changed?: string[] };

/**
 * Creating a new ANDW.md. Two steps: `setupPrepare` reads only and returns a preview plus a one-time token; `setupCommit`
 * needs that token and writes exactly one new file named ANDW.md. The renderer never sends a path, a file name or the file text to be written.
 */
export interface SetupPrepareRequest {
  rootId: string;
  targetId: string;
  /** What the screen showed for the target (the same check as the instruction copy). */
  expected: SetupExpectation;
  draft: SetupDraft;
}
export interface SetupPreview {
  /** Opaque, single-use, short-lived. Bound to this window, folder, target, destination and the exact text below. */
  token: string;
  /** The real absolute destination, computed in main. The file name is always ANDW.md. */
  absolutePath: string;
  fileName: 'ANDW.md';
  /** The full text that will be written (UTF-8, no BOM). */
  text: string;
  sha256: string;
  byteLength: number;
  kind: 'project' | 'workspace';
  name: string;
  id?: string;
  documentCount: number;
  expiresAt: string;
}
export type SetupErrorCode =
  | 'unknown-root' // the folder is not (or no longer) the one this window shows
  | 'root-switched'
  | 'unsupported-os' // in-app creation is provided on Windows only (the folder cannot be pinned elsewhere)
  | 'invalid-request'
  | 'invalid-definition'
  | 'invalid-document'
  | 'target-not-found'
  | 'unavailable' // the folder cannot be reached / is outside the opened folder
  | 'not-creatable' // not an unconfigured target
  | 'exists' // something named ANDW.md is already there (any kind, any state): never overwritten
  | 'stale' // the screen / the preview is out of date
  | 'unsafe-path' // a link / junction / changed route
  | 'pin-failed' // the folder could not be held against a swap
  | 'token-invalid'
  | 'token-used'
  | 'token-expired'
  | 'token-mismatch' // another window / folder / target
  | 'permission-denied'
  | 'write-failed'
  | 'verify-failed';
export type SetupPrepareResult = { ok: true; preview: SetupPreview } | { ok: false; code: SetupErrorCode; message: string; pointer?: string };
export interface SetupCommitRequest {
  rootId: string;
  token: string;
  /** The SHA-256 of the text the user was shown; the write is refused when it is not the text main holds for the token. */
  sha256: string;
}
export type SetupCommitResult =
  | { ok: true; path: string; sha256: string; size: number; kind: 'project' | 'workspace'; /** Fresh state of the folder, read after the file was verified; null when reloading failed (the file IS created). */ snapshot: RootSnapshot | null; /** Non-fatal problems after a verified creation (e.g. the folder watcher could not be restarted). The file IS created. */ warnings?: string[] }
  | {
      ok: false;
      code: SetupErrorCode;
      message: string;
      /**
       * Whether a file named ANDW.md exists because of this attempt. `false` = nothing was created (refused / failed before the file was opened);
       * `true` = a file was created (it may be incomplete or unverified; never deleted automatically); `'unknown'` = it cannot be known, check the folder.
       */
      created: boolean | 'unknown';
      path?: string;
      /** For `pin-failed`: the real OS error code and where it happened (no paths, no file contents). */
      diagnostic?: string;
    };

/**
 * Adding documents to an EXISTING ANDW.md. A separate authority from creation: `setupAddPrepare` reads only and returns the
 * exact edit plus a one-time token; `setupAddCommit` needs that token and changes exactly one file (that ANDW.md) after backing it up.
 * The renderer never sends a path to write, a file name or text: only the target id, what the screen showed, and the entries to add.
 */
export interface SetupAddPrepareRequest {
  rootId: string;
  /** `root` (a Project folder opened directly) or `project:<id>` (a Project registered in the opened Workspace). Never a Workspace. */
  targetId: string;
  expected: SetupExpectation;
  draft: { documents: SetupDraftDocument[] };
}
export interface SetupAddPreview {
  token: string;
  /** The real absolute path of the ANDW.md that will be changed (computed in main). */
  absolutePath: string;
  fileName: 'ANDW.md';
  projectId: string;
  projectName: string;
  existingDocumentCount: number;
  addedDocuments: SetupDraftDocument[];
  /** SHA-256 / size of the ANDW.md as it is NOW (the original the change is bound to). */
  originalSha256: string;
  originalByteLength: number;
  /** The whole ANDW.md after the change, and its SHA-256 / size. */
  text: string;
  sha256: string;
  byteLength: number;
  /** The one edit: `removed` (empty unless an empty `[]` is replaced) is replaced by `added`, which starts on line `line`. */
  diff: { line: number; removed: string; added: string };
  /** Where a copy of the original is stored BEFORE the change (inside the app's own data folder, never in the user's folder). */
  backupLocation: string;
  expiresAt: string;
}
export type SetupAddErrorCode =
  | 'unknown-root'
  | 'root-switched'
  | 'unsupported-os'
  | 'invalid-request'
  | 'invalid-document'
  | 'duplicate'
  | 'target-not-found'
  | 'unavailable'
  | 'not-editable'
  | 'wrong-owner'
  | 'stale'
  | 'unsafe-path'
  | 'pin-failed'
  | 'unsupported-format'
  | 'too-large'
  | 'token-invalid'
  | 'token-used'
  | 'token-expired'
  | 'token-mismatch'
  | 'permission-denied'
  | 'backup-failed'
  | 'permissions-differ'
  | 'write-failed'
  | 'verify-failed';
export type SetupAddPrepareResult = { ok: true; preview: SetupAddPreview } | { ok: false; code: SetupAddErrorCode; message: string; pointer?: string };
export interface SetupAddCommitRequest {
  rootId: string;
  token: string;
  /** SHA-256 of the resulting text the user was shown. */
  sha256: string;
  /** SHA-256 of the original ANDW.md the user was shown. */
  originalSha256: string;
}
export type SetupAddCommitResult =
  | { ok: true; path: string; originalSha256: string; sha256: string; size: number; addedCount: number; backup: { file: string; sha256: string }; snapshot: RootSnapshot | null; warnings?: string[] }
  | {
      ok: false;
      code: SetupAddErrorCode;
      message: string;
      /** Whether ANDW.md was replaced by this attempt: `false` = exactly as before; `true` = replaced (verification failed); `unknown` = check the file. */
      changed: boolean | 'unknown';
      /** The copy of the original, when one was made (kept; never deleted automatically). */
      backup?: { file: string };
      path?: string;
      diagnostic?: string;
    };

/**
 * Main → renderer: the opened root changed on disk. A hint only — the renderer re-reads through the normal
 * root-bounded IPC. `generation` increases with every notice of one watcher; `rootId` lets the renderer drop notices of a root
 * that is no longer the open one.
 */
export interface RootChangeNotice {
  rootId: string;
  generation: number;
  kind: 'changed' | 'problem';
  /** Root-relative Markdown paths that changed (may be empty when only the set of files / folders changed). */
  paths: string[];
  /** Files or folders may have been added / removed / renamed (or events were lost): rescan the tree. */
  structural: boolean;
  /** Individual paths cannot be trusted: re-read everything that is on screen. */
  rescan: boolean;
  /** Japanese message for kind 'problem' (watcher error, being reconnected). */
  message?: string;
}

export interface AppInfo {
  version: string;
  platform: string;
}

/** API exposed on `window.andw` by the preload script. */
export interface AndwApi {
  openFolder(): Promise<OpenFolderResult>;
  reloadRoot(rootId: string): Promise<ReloadRootResult>;
  readDocument(rootId: string, path: string): Promise<ReadDocumentResult>;
  readImage(rootId: string, path: string): Promise<ReadImageResult>;
  getSettings(): Promise<AppSettings>;
  updateSettings(patch: SettingsPatch): Promise<AppSettings>;
  /** Copies target-scoped instructions. The renderer names only the opened root and a target id; main re-reads the state. */
  copySetupInstructions(rootId: string, targetId: string, expected: SetupExpectation): Promise<CopySetupResult>;
  /** Creates a NEW ANDW.md. `setupPrepare` writes nothing; `setupCommit` needs its token and writes only that one file. */
  setupPrepare(request: SetupPrepareRequest): Promise<SetupPrepareResult>;
  setupCommit(request: SetupCommitRequest): Promise<SetupCommitResult>;
  /** Discards a preview token (dialog closed / canceled). Only ever reduces what can be written. */
  setupCancel(token: string): Promise<void>;
  /** Adds documents to an EXISTING ANDW.md. Separate from creation: prepare writes nothing; commit needs its token and backs the original up first. */
  setupAddPrepare(request: SetupAddPrepareRequest): Promise<SetupAddPrepareResult>;
  setupAddCommit(request: SetupAddCommitRequest): Promise<SetupAddCommitResult>;
  setupAddCancel(token: string): Promise<void>;
  copyText(text: string): Promise<boolean>;
  openExternal(url: string): Promise<boolean>;
  reportAppearance(theme: ResolvedTheme): void;
  getMetadata(rootId: string): Promise<RootMetadata>;
  setMetadata(rootId: string, metadata: RootMetadata): Promise<RootMetadata>;
  checkLinks(rootId: string, docPath: string, paths: string[]): Promise<LinkCheckResult[]>;
  /** Prints the print preview that is currently open in this window to a PDF the user names. Never touches the Markdown source. */
  exportPdf(request: PdfExportRequest): Promise<ExportResult>;
  /** Writes a static, offline HTML file (+ `<name>_assets/`) the user names. */
  exportHtml(request: HtmlExportRequest): Promise<ExportResult>;
  /** Read-only Git history of one Markdown document of the opened folder. Never changes the repository. */
  getGitHistory(request: GitHistoryRequest): Promise<GitHistoryResult>;
  /** The text of two versions of the document (past commits / the current file) for the read-only diff view. */
  getVersions(request: VersionsRequest): Promise<VersionsResult>;
  /** Local snapshots: opt-in per folder, stored in ANDW's own data folder, never in the user's folder. */
  snapshotStatus(rootId: string): Promise<SnapshotStatus | null>;
  snapshotConfigure(request: SnapshotConfigureRequest): Promise<SnapshotConfigureResult>;
  snapshotCapture(request: SnapshotCaptureRequest): Promise<SnapshotCaptureResult>;
  snapshotList(request: SnapshotListRequest): Promise<SnapshotListResult>;
  snapshotClear(request: SnapshotClearRequest): Promise<SnapshotClearResult>;
  /** Restoring a past version into the document. `restorePrepare` only reads and remembers; `restoreApply` writes, and only with `confirm: true`. */
  restorePrepare(request: RestorePrepareRequest): Promise<RestorePrepareResult>;
  restoreApply(request: RestoreApplyRequest): Promise<RestoreApplyResult>;
  /** Subscribes to on-disk changes of the opened root. Returns the unsubscribe function. */
  onRootChanged(listener: (notice: RootChangeNotice) => void): () => void;
  info: AppInfo;
}

export const MAX_COPY_TEXT = 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
