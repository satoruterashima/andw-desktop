/** Data model shared by main (producer) and renderer (consumer). JSON-serializable only. */

export const DOCUMENT_ROLES = [
  'overview',
  'requirements',
  'architecture',
  'design',
  'specification',
  'workflow',
  'api',
  'testing',
  'manual',
  'plan',
  'security',
  'decision',
  'other',
] as const;
export type DocumentRole = (typeof DOCUMENT_ROLES)[number];

export type IssueSeverity = 'error' | 'warning';

export interface Issue {
  code: string;
  severity: IssueSeverity;
  /** Human-readable Japanese message. Never contains file contents. */
  message: string;
  /** Location inside the definition, e.g. `documents[2].path`. */
  pointer?: string;
  /** Relative path (from the selected root) of the ANDW.md that produced the issue. */
  source?: string;
}

export type DocumentState = 'ok' | 'missing' | 'blocked';

export interface DocumentEntryView {
  id: string;
  role: DocumentRole;
  /** Normalized path relative to the selected root. Empty when blocked before resolution. */
  path: string;
  /** Path exactly as written in ANDW.md (for display in warnings). */
  declaredPath: string;
  /** First H1 of the document, when it could be read. */
  title?: string;
  state: DocumentState;
}

export type ProjectStatus = 'ok' | 'warning' | 'error';

export interface ProjectView {
  id: string;
  name: string;
  /** Project directory relative to the selected root ('' = the root itself). */
  dirPath: string;
  status: ProjectStatus;
  issues: Issue[];
  documents: DocumentEntryView[];
}

export interface TreeNode {
  name: string;
  /** Normalized path relative to the selected root. */
  path: string;
  kind: 'dir' | 'file';
  children?: TreeNode[];
}

export type RootKind = 'workspace' | 'project' | 'quick';
export type DefinitionStatus = 'absent' | 'valid' | 'invalid';

/**
 * State of an ANDW.md that the app can offer setup instructions for. It is about the DEFINITION FILE only:
 * a Project whose documents are missing is still `configured` when its ANDW.md is valid (ProjectView.status says that, separately).
 */
export type SetupStatus = 'configured' | 'unconfigured' | 'needs-review' | 'unavailable';
export interface SetupTarget {
  /** `root` or `project:<id>` (registered Workspace Project). Never a path: main resolves it again on every use. */
  targetId: string;
  kind: RootKind;
  name: string;
  /** Folder relative to the selected root ('' = the root). Display only for `unavailable`. */
  dirPath: string;
  /** ANDW.md relative to the selected root. */
  definitionPath: string;
  status: SetupStatus;
  /**
   * Identity of exactly what the screen showed: a SHA-256 over kind, name, folder, definition path, state and the bytes of the definition
   * (and, for a Workspace Project, of the registering Workspace definition). A hash only: no file text, no absolute path leaves main.
   * The copy is refused when it differs from the freshly read one.
   */
  fingerprint: string;
  /** Short Japanese explanation for every state except `configured`. */
  reason: string | null;
}
export const MAX_SETUP_TARGETS = 200;

export interface RootSnapshot {
  rootId: string;
  /** Folder name of the selected root (never the full absolute path). */
  folderName: string;
  kind: RootKind;
  /** Display title: definition `name` when valid, otherwise the folder name. */
  title: string;
  definition: { status: DefinitionStatus; issues: Issue[] };
  projects: ProjectView[];
  /** ANDW.md state of the root and of each Project registered in a Workspace (capped at MAX_SETUP_TARGETS). */
  setupTargets: SetupTarget[];
  setupTruncated: boolean;
  tree: TreeNode[];
  markdownFileCount: number;
  /** True when the scan stopped at a safety limit. */
  treeTruncated: boolean;
  loadedAt: string;
}
