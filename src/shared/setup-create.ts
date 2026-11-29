/**
 * ANDW.md creation: the pure part shared by main (authority) and renderer (early feedback).
 *
 * The renderer only ever sends a structured DRAFT (kind, name, id, documents). The file text is generated HERE from the draft, in main, and is
 * parsed back with `parseAndwDefinition` before anything is previewed or written. Nothing is auto-corrected: an invalid id / path / name is
 * reported and refused, never rewritten.
 */
import { parse as parseYaml } from 'yaml';
import { ANDW_FILE_NAME, ID_PATTERN, parseAndwDefinition } from './andw-definition';
import { DOCUMENT_ROLES, type DocumentRole } from './model';
import { validateRelativePath } from './relative-path';

/**
 * In-app creation of ANDW.md is provided ONLY where the destination folder can be pinned against a swap of the route (Windows: exclusive directory
 * handle). Everywhere else main refuses prepare and commit (ADR-047). Reading, Quick View and the instruction copy are unaffected.
 */
export const SETUP_CREATE_PLATFORMS: readonly string[] = ['win32'];
export const isSetupCreateSupported = (platform: string): boolean => SETUP_CREATE_PLATFORMS.includes(platform);

export const MAX_SETUP_DOCUMENTS = 500;
export const MAX_SETUP_NAME = 200;
export const MAX_SETUP_ID = 128;
/** The generated file is a few KiB; anything near this is a bug or an attack. */
export const MAX_SETUP_FILE_BYTES = 256 * 1024;

export interface SetupDraftDocument {
  id: string;
  role: DocumentRole;
  /** Relative to the folder that will hold the ANDW.md (the "definition directory"). */
  path: string;
}
export interface SetupDraft {
  kind: 'project' | 'workspace';
  name: string;
  /** Project only. */
  id?: string;
  /** Project only (a Workspace is created with `projects: []` and never has documents). */
  documents: SetupDraftDocument[];
}

export type DraftProblem = { code: 'invalid-definition' | 'invalid-document'; message: string; pointer?: string };
export type DraftCheck = { ok: true; draft: SetupDraft } | ({ ok: false } & DraftProblem);

// Built from escapes (not a literal) so no raw line-separator character ever sits in this source file.
const CONTROL = new RegExp('[\u0000-\u001f\u007f-\u009f\u2028\u2029]');
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (code: DraftProblem['code'], message: string, pointer?: string): DraftCheck => ({ ok: false, code, message, ...(pointer ? { pointer } : {}) });

export const isMarkdownDocPath = (p: string): boolean => /\.md$/i.test(p);

export function checkName(name: string): string | null {
  if (name.length === 0 || name.trim().length === 0) return '表示名を入力してください。';
  if (name !== name.trim()) return '表示名の先頭・末尾に空白は使えません（自動では削りません）。';
  if (name.length > MAX_SETUP_NAME) return `表示名は${MAX_SETUP_NAME}文字以内にしてください。`;
  if (CONTROL.test(name) || LONE_SURROGATE.test(name)) return '表示名に制御文字・改行は使えません。';
  return null;
}
export function checkId(id: string, what = 'ID'): string | null {
  if (id.length === 0) return `${what}を入力してください。`;
  if (id.length > MAX_SETUP_ID || !ID_PATTERN.test(id)) return `${what}は英小文字・数字・ハイフンのみで、先頭と末尾は英数字にしてください（自動では変換しません）。`;
  return null;
}

/** Strict, shape-and-value validation of an UNTRUSTED draft (from the renderer). Pure. */
export function checkDraft(input: unknown): DraftCheck {
  if (!isPlainObject(input)) return bad('invalid-definition', '入力の形式が正しくありません。');
  for (const key of Object.keys(input)) if (!['kind', 'name', 'id', 'documents'].includes(key)) return bad('invalid-definition', `未定義の項目「${key.slice(0, 40)}」があります。`);
  const { kind, name, id, documents } = input;
  if (kind !== 'project' && kind !== 'workspace') return bad('invalid-definition', 'ProjectかWorkspaceかを選んでください。', 'kind');
  if (typeof name !== 'string') return bad('invalid-definition', '表示名を入力してください。', 'name');
  const nameProblem = checkName(name);
  if (nameProblem) return bad('invalid-definition', nameProblem, 'name');
  if (!Array.isArray(documents)) return bad('invalid-document', '文書の一覧の形式が正しくありません。', 'documents');
  if (documents.length > MAX_SETUP_DOCUMENTS) return bad('invalid-document', `登録できる文書は${MAX_SETUP_DOCUMENTS}件までです。`, 'documents');

  if (kind === 'workspace') {
    if (id !== undefined) return bad('invalid-definition', 'WorkspaceにはIDを付けません。', 'id');
    if (documents.length > 0) return bad('invalid-document', 'Workspaceには文書を登録しません（projectsは空で作成します）。', 'documents');
    return { ok: true, draft: { kind, name, documents: [] } };
  }

  if (typeof id !== 'string') return bad('invalid-definition', 'Project IDを入力してください。', 'id');
  const idProblem = checkId(id, 'Project ID');
  if (idProblem) return bad('invalid-definition', idProblem, 'id');
  const out: SetupDraftDocument[] = [];
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  for (const [index, entry] of documents.entries()) {
    const pointer = `documents[${index}]`;
    if (!isPlainObject(entry)) return bad('invalid-document', '文書の項目の形式が正しくありません。', pointer);
    for (const key of Object.keys(entry)) if (!['id', 'role', 'path'].includes(key)) return bad('invalid-document', `文書に未定義の項目「${key.slice(0, 40)}」があります。`, pointer);
    if (typeof entry.id !== 'string' || typeof entry.role !== 'string' || typeof entry.path !== 'string') return bad('invalid-document', '文書にはid・role・pathが必要です。', pointer);
    const docIdProblem = checkId(entry.id, '文書ID');
    if (docIdProblem) return bad('invalid-document', `${docIdProblem}（${entry.path.slice(0, 80)}）`, `${pointer}.id`);
    if (!(DOCUMENT_ROLES as readonly string[]).includes(entry.role)) return bad('invalid-document', `roleが正しくありません（${entry.role.slice(0, 40)}）。`, `${pointer}.role`);
    const checked = validateRelativePath(entry.path);
    if (!checked.ok) return bad('invalid-document', `パス「${entry.path.slice(0, 80)}」は登録できません（${checked.reason}）。`, `${pointer}.path`);
    // The path is written exactly as given: a path that is not already in normalized form is refused, never silently rewritten.
    if (checked.normalized !== entry.path) return bad('invalid-document', `パス「${entry.path.slice(0, 80)}」は正規の形式（例: docs/a.md）ではありません。`, `${pointer}.path`);
    if (!isMarkdownDocPath(entry.path)) return bad('invalid-document', `「${entry.path.slice(0, 80)}」は .md ファイルではないため登録できません。`, `${pointer}.path`);
    if (entry.path.toLowerCase() === ANDW_FILE_NAME.toLowerCase()) return bad('invalid-document', 'ANDW.md自身は文書として登録しません。', `${pointer}.path`);
    if (seenIds.has(entry.id)) return bad('invalid-document', `文書ID「${entry.id}」が重複しています。`, `${pointer}.id`);
    if (seenPaths.has(entry.path.toLowerCase())) return bad('invalid-document', `パス「${entry.path.slice(0, 80)}」が重複しています。`, `${pointer}.path`);
    seenIds.add(entry.id);
    seenPaths.add(entry.path.toLowerCase());
    out.push({ id: entry.id, role: entry.role as DocumentRole, path: entry.path });
  }
  return { ok: true, draft: { kind, name, id, documents: out } };
}

const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;
/**
 * A YAML scalar for a string: written plain ONLY when the YAML parser (the same core schema `parseAndwDefinition` uses) reads it back as exactly
 * that string - so `123`, `true`, `null`, `1e3`, `0x1f` and the like are double-quoted (JSON-escaped) and stay strings. Verified again by the
 * whole-document round trip in `renderAndwMd`.
 */
export function scalar(value: string): string {
  if (PLAIN.test(value)) {
    try {
      if (parseYaml(value, { schema: 'core', strict: true }) === value) return value;
    } catch {
      // not plain-safe: quote it
    }
  }
  return JSON.stringify(value);
}

// encodeURIComponent leaves ( ) ! ' * ~ alone: parentheses would end a Markdown link destination early, so they are percent-encoded too.
const linkTarget = (p: string): string => p.split('/').map((seg) => encodeURIComponent(seg).replace(/[()!'*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');

/**
 * The full text of the new ANDW.md for a VALIDATED draft: front matter in ANDW.md v1 form plus a small body (the title and links to the selected
 * documents only; nothing about the project is invented). Verified by parsing it back: it must be valid and say exactly what the draft says.
 */
export function renderAndwMd(draft: SetupDraft): { ok: true; text: string } | { ok: false; message: string } {
  const lines = ['---', 'andw_version: 1', `type: ${draft.kind}`];
  if (draft.kind === 'project') lines.push(`id: ${scalar(draft.id ?? '')}`);
  lines.push(`name: ${scalar(draft.name)}`);
  if (draft.kind === 'workspace') lines.push('projects: []');
  else if (draft.documents.length === 0) lines.push('documents: []');
  else {
    lines.push('documents:');
    for (const d of draft.documents) lines.push(`  - id: ${scalar(d.id)}`, `    role: ${d.role}`, `    path: ${scalar(d.path)}`);
  }
  lines.push('---', '', `# ${draft.name.replace(/([\\`*_{}[\]<>()#+!|~&])/g, '\\$1')}`, '');
  if (draft.kind === 'project' && draft.documents.length > 0) {
    lines.push('## 文書', '');
    for (const d of draft.documents) lines.push(`- [${d.id}](${linkTarget(d.path)})`);
    lines.push('');
  }
  const text = lines.join('\n');
  const parsed = parseAndwDefinition(text);
  if (parsed.status !== 'valid' || parsed.issues.length > 0) return { ok: false, message: '生成したANDW.mdを検証できませんでした（形式エラー）。入力を見直してください。' };
  const def = parsed.definition;
  const same =
    def.type === draft.kind &&
    def.name === draft.name &&
    (def.type === 'project'
      ? def.id === draft.id && def.documents.length === draft.documents.length && def.documents.every((d, i) => d.id === draft.documents[i]?.id && d.role === draft.documents[i]?.role && d.path === draft.documents[i]?.path)
      : def.projects.length === 0);
  if (!same) return { ok: false, message: '生成したANDW.mdが入力と一致しませんでした。入力を見直してください。' };
  return { ok: true, text };
}

/** Suggestions only (the user confirms or edits them). Never applied silently. */
export function suggestId(source: string, fallback: string): string {
  const slug = source.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/g, '');
  return slug.length > 0 && ID_PATTERN.test(slug) ? slug : fallback;
}

/** What a wizard was opened for. Fixed at open time: a retry must find exactly this target again, never another one. */
export interface SetupTargetIdentity {
  targetId: string;
  kind: string;
  name: string;
  dirPath: string;
  definitionPath: string;
}
export const TARGET_CHANGED_MESSAGE = '対象のフォルダが変わりました。何も書き込んでいません。閉じて、概要から選び直してください（最初に選んだ内容は別のフォルダには引き継ぎません）。';
export const TARGET_UNAVAILABLE_MESSAGE = '対象が設定済み・要確認・参照不可になった、または定義から外れたため、続けられません。何も書き込んでいません。閉じて、概要の最新の状態を確認してください。';

/** null = the live target is the one the wizard was opened for and may still be created; otherwise why not (never "use another target"). */
export function targetIdentityProblem(opened: SetupTargetIdentity, live: (SetupTargetIdentity & { status: string }) | undefined): string | null {
  if (!live || live.status !== 'unconfigured') return TARGET_UNAVAILABLE_MESSAGE;
  if (live.targetId !== opened.targetId || live.kind !== opened.kind || live.dirPath !== opened.dirPath || live.definitionPath !== opened.definitionPath || live.name !== opened.name) return TARGET_CHANGED_MESSAGE;
  return null;
}

/**
 * A SUGGESTION of a document role from the FILE NAME only (static rules; no file content is read, no AI, no network). Only clear names are
 * classified; anything ambiguous, or matching two different roles, stays `other`. The user decides: this never overrides a choice.
 */
const TOKEN_RULES: [DocumentRole, readonly string[]][] = [
  ['overview', ['readme']],
  ['requirements', ['requirements', 'requirement']],
  ['architecture', ['architecture']],
  ['specification', ['specification']],
  ['workflow', ['workflow']],
  ['testing', ['test', 'tests', 'testing', 'testplan']],
  ['decision', ['decision', 'decisions', 'adr']],
  ['security', ['security']],
  ['manual', ['manual']],
  ['design', ['design']],
  ['plan', ['plan']],
];
const PHRASE_RULES: [DocumentRole, readonly string[]][] = [
  ['requirements', ['要件']],
  ['architecture', ['アーキテクチャ', '構成設計']],
  ['specification', ['仕様書']],
  ['workflow', ['ワークフロー', 'フロー']],
  ['testing', ['テスト', '試験']],
  ['decision', ['決定事項', '意思決定']],
  ['security', ['セキュリティ']],
  ['manual', ['マニュアル', '利用手順', '操作説明']],
  ['design', ['設計書', '設計']],
  ['plan', ['計画']],
];
export function suggestRole(relPath: string): DocumentRole {
  const base = (relPath.split('/').pop() ?? relPath).replace(/\.md$/i, '').toLowerCase();
  const tokens = base.split(/[^a-z0-9]+/).filter(Boolean);
  const joined = tokens.join('');
  const hit = new Set<DocumentRole>();
  // API documents first: "API_SPEC", "api-reference", "API仕様", "API設計" are api, not specification / design
  const apiWord = tokens.includes('api') || base.includes('api');
  if (apiWord && (tokens.some((t) => ['spec', 'specification', 'reference', 'docs'].includes(t)) || /api(仕様|設計|リファレンス)/.test(base) || tokens.join('') === 'api')) return 'api';
  for (const [role, words] of TOKEN_RULES) if (words.some((w) => tokens.includes(w) || joined === w)) hit.add(role);
  for (const [role, words] of PHRASE_RULES) if (words.some((w) => base.includes(w))) hit.add(role);
  // "test plan" / "テスト計画": the more specific role wins over the generic "plan" / "design"
  if (hit.has('testing')) { hit.delete('plan'); hit.delete('design'); }
  if (hit.has('architecture')) hit.delete('design');
  if (hit.has('specification')) hit.delete('design');
  if (hit.has('requirements')) hit.delete('design');
  return hit.size === 1 ? [...hit][0]! : 'other';
}
