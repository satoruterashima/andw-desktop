/**
 * ANDW.md v1 frontmatter parser and validator (docs/06_ANDW_SPEC.md,
 * schema/andw-v1.schema.json). Pure: no file system access.
 *
 * Policy (proposed in docs/14_ADR.md ADR-016):
 * - Structural errors (version, type, name, ids, unknown keys, duplicates)
 *   make the whole definition invalid → caller falls back to Quick View.
 * - An entry whose `path` is unsafe is kept out of the definition and reported
 *   as a warning; other entries stay usable.
 * - Nothing is auto-corrected and nothing is written back.
 */
import { parseDocument, isAlias, visit } from 'yaml';
import { DOCUMENT_ROLES, type DocumentRole, type Issue } from './model';
import { PATH_REJECT_MESSAGES, validateRelativePath } from './relative-path';

export const ANDW_FILE_NAME = 'ANDW.md';
export const ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const MAX_ID = 128;
const MAX_NAME = 200;
const MAX_ENTRIES = 2000;
const MAX_FRONTMATTER_BYTES = 256 * 1024;

export interface DefinedDocument {
  id: string;
  role: DocumentRole;
  /** Normalized, relative to the ANDW.md directory. null when the path was rejected. */
  path: string | null;
  declaredPath: string;
}

export interface DefinedProjectRef {
  id: string;
  path: string | null;
  declaredPath: string;
}

export type AndwDefinition =
  | { type: 'project'; id: string; name: string; documents: DefinedDocument[] }
  | { type: 'workspace'; name: string; projects: DefinedProjectRef[] };

export type ParseResult =
  | { status: 'valid'; definition: AndwDefinition; issues: Issue[] }
  | { status: 'invalid'; issues: Issue[] };

const issue = (code: string, severity: Issue['severity'], message: string, pointer?: string): Issue =>
  pointer === undefined ? { code, severity, message } : { code, severity, message, pointer };

/** Extracts the leading YAML frontmatter block. Returns null when there is none. */
export function extractFrontmatter(text: string): { yaml: string; body: string } | null {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const match = /^---[ \t]*\r?\n/.exec(source);
  if (!match) return null;
  const rest = source.slice(match[0].length);
  const close = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!close) return null;
  return { yaml: rest.slice(0, close.index), body: rest.slice(close.index + close[0].length) };
}

/** Removes a leading frontmatter block (if any) for display purposes. */
export function stripFrontmatter(text: string): string {
  return extractFrontmatter(text)?.body ?? (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkUnknownKeys(obj: Record<string, unknown>, allowed: readonly string[], pointer: string, issues: Issue[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      issues.push(issue('unknown-key', 'error', `未定義のキー「${key}」があります（v1では使用できません）。`, pointer ? `${pointer}.${key}` : key));
    }
  }
}

function checkId(value: unknown, pointer: string, issues: Issue[]): value is string {
  if (typeof value !== 'string' || value.length === 0) {
    issues.push(issue('id-required', 'error', 'idが必要です。', pointer));
    return false;
  }
  if (value.length > MAX_ID || !ID_PATTERN.test(value)) {
    issues.push(issue('id-format', 'error', `id「${value.slice(0, 60)}」は英小文字・数字・ハイフンのみ、先頭と末尾は英数字にしてください。`, pointer));
    return false;
  }
  return true;
}

function checkPath(value: unknown, pointer: string, issues: Issue[]): { path: string | null; declared: string } {
  const declared = typeof value === 'string' ? value : '';
  if (typeof value !== 'string') {
    issues.push(issue('path-required', 'error', 'pathが必要です。', pointer));
    return { path: null, declared };
  }
  const result = validateRelativePath(value);
  if (!result.ok) {
    issues.push(issue(`path-${result.reason}`, 'warning', `パス「${value.slice(0, 120)}」を読み込みませんでした：${PATH_REJECT_MESSAGES[result.reason]}`, pointer));
    return { path: null, declared };
  }
  return { path: result.normalized, declared };
}

/** Parses and validates an ANDW.md file's full text. */
export function parseAndwDefinition(text: string): ParseResult {
  const fm = extractFrontmatter(text);
  if (!fm) {
    return { status: 'invalid', issues: [issue('no-frontmatter', 'error', 'ANDW.mdの先頭にYAML Frontmatter（---で囲んだ定義）がありません。')] };
  }
  if (fm.yaml.length > MAX_FRONTMATTER_BYTES) {
    return { status: 'invalid', issues: [issue('frontmatter-too-large', 'error', 'Frontmatterが大きすぎます（256KB以内）。')] };
  }

  const doc = parseDocument(fm.yaml, { schema: 'core', uniqueKeys: true, prettyErrors: false, strict: true });
  const issues: Issue[] = [];
  for (const error of doc.errors) {
    issues.push(issue('yaml-syntax', 'error', `YAMLの構文エラー: ${error.message.split('\n')[0]?.slice(0, 160) ?? ''}`));
  }
  for (const warning of doc.warnings) {
    issues.push(issue('yaml-warning', 'error', `YAMLの解釈に問題があります: ${warning.message.split('\n')[0]?.slice(0, 160) ?? ''}`));
  }
  let usesAnchors = false;
  visit(doc, {
    Node(_key, node) {
      if (isAlias(node) || ('anchor' in node && node.anchor)) usesAnchors = true;
      if ('tag' in node && typeof node.tag === 'string' && !node.tag.startsWith('tag:yaml.org,2002:')) usesAnchors = true;
    },
  });
  if (usesAnchors) issues.push(issue('yaml-anchor', 'error', 'YAMLのアンカー・エイリアス・独自タグはv1では使用できません。'));
  if (issues.length > 0) return { status: 'invalid', issues };

  const data: unknown = doc.toJS({ maxAliasCount: 0 });
  if (!isPlainObject(data)) {
    return { status: 'invalid', issues: [issue('not-an-object', 'error', 'Frontmatterはキーと値の形式で記述してください。')] };
  }

  if (data.andw_version === undefined) {
    issues.push(issue('version-required', 'error', 'andw_version（整数 1）が必要です。', 'andw_version'));
  } else if (data.andw_version !== 1) {
    issues.push(issue('version-unsupported', 'error', `andw_version「${String(data.andw_version).slice(0, 20)}」には対応していません。このANDWはv1のみ解釈します。`, 'andw_version'));
  }
  const type = data.type;
  if (type !== 'workspace' && type !== 'project') {
    issues.push(issue('type-invalid', 'error', 'typeは「workspace」または「project」を指定してください。', 'type'));
  }
  const name = data.name;
  if (typeof name !== 'string' || name.trim().length === 0) {
    issues.push(issue('name-required', 'error', 'name（表示名）が必要です。', 'name'));
  } else if (name.length > MAX_NAME) {
    issues.push(issue('name-too-long', 'error', 'nameは200文字以内にしてください。', 'name'));
  }
  if (issues.length > 0) return { status: 'invalid', issues };

  if (type === 'project') {
    checkUnknownKeys(data, ['andw_version', 'type', 'id', 'name', 'documents'], '', issues);
    const idOk = checkId(data.id, 'id', issues);
    const documents: DefinedDocument[] = [];
    if (!Array.isArray(data.documents)) {
      issues.push(issue('documents-required', 'error', 'documents（文書の一覧）が必要です。空の場合は [] と記述してください。', 'documents'));
    } else if (data.documents.length > MAX_ENTRIES) {
      issues.push(issue('too-many-entries', 'error', `documentsは${MAX_ENTRIES}件以内にしてください。`, 'documents'));
    } else {
      const seenIds = new Set<string>();
      const seenPaths = new Set<string>();
      data.documents.forEach((entry, index) => {
        const pointer = `documents[${index}]`;
        if (!isPlainObject(entry)) {
          issues.push(issue('entry-invalid', 'error', '文書の項目は id / role / path を持つ形式で記述してください。', pointer));
          return;
        }
        checkUnknownKeys(entry, ['id', 'role', 'path'], pointer, issues);
        const entryIdOk = checkId(entry.id, `${pointer}.id`, issues);
        const role = entry.role;
        const roleOk = typeof role === 'string' && (DOCUMENT_ROLES as readonly string[]).includes(role);
        if (!roleOk) issues.push(issue('role-invalid', 'error', `role「${String(role ?? '').slice(0, 40)}」は標準roleではありません。`, `${pointer}.role`));
        const { path, declared } = checkPath(entry.path, `${pointer}.path`, issues);
        if (!entryIdOk || !roleOk) return;
        const id = entry.id as string;
        if (seenIds.has(id)) {
          issues.push(issue('duplicate-id', 'error', `文書id「${id}」が重複しています。`, `${pointer}.id`));
          return;
        }
        seenIds.add(id);
        if (path !== null) {
          const key = path.toLowerCase();
          if (seenPaths.has(key)) issues.push(issue('duplicate-path', 'warning', `パス「${declared}」が複数の文書に登録されています。`, `${pointer}.path`));
          seenPaths.add(key);
          if (!/\.md$/i.test(path)) {
            issues.push(issue('not-markdown', 'warning', `「${declared}」は .md ファイルではないため登録できません。`, `${pointer}.path`));
            documents.push({ id, role: role as DocumentRole, path: null, declaredPath: declared });
            return;
          }
        }
        documents.push({ id, role: role as DocumentRole, path, declaredPath: declared });
      });
    }
    if (issues.some((i) => i.severity === 'error') || !idOk) return { status: 'invalid', issues };
    return { status: 'valid', definition: { type: 'project', id: data.id as string, name: (name as string).trim(), documents }, issues };
  }

  checkUnknownKeys(data, ['andw_version', 'type', 'name', 'projects'], '', issues);
  const projects: DefinedProjectRef[] = [];
  if (!Array.isArray(data.projects)) {
    issues.push(issue('projects-required', 'error', 'projects（Projectの一覧）が必要です。空の場合は [] と記述してください。', 'projects'));
  } else if (data.projects.length > MAX_ENTRIES) {
    issues.push(issue('too-many-entries', 'error', `projectsは${MAX_ENTRIES}件以内にしてください。`, 'projects'));
  } else {
    const seenIds = new Set<string>();
    data.projects.forEach((entry, index) => {
      const pointer = `projects[${index}]`;
      if (!isPlainObject(entry)) {
        issues.push(issue('entry-invalid', 'error', 'Projectの項目は id / path を持つ形式で記述してください。', pointer));
        return;
      }
      checkUnknownKeys(entry, ['id', 'path'], pointer, issues);
      if (!checkId(entry.id, `${pointer}.id`, issues)) return;
      const id = entry.id as string;
      const { path, declared } = checkPath(entry.path, `${pointer}.path`, issues);
      if (seenIds.has(id)) {
        issues.push(issue('duplicate-id', 'error', `Project id「${id}」が重複しています。`, `${pointer}.id`));
        return;
      }
      seenIds.add(id);
      projects.push({ id, path, declaredPath: declared });
    });
  }
  if (issues.some((i) => i.severity === 'error')) return { status: 'invalid', issues };
  return { status: 'valid', definition: { type: 'workspace', name: (name as string).trim(), projects }, issues };
}
