/**
 * Adding documents to an EXISTING ANDW.md: the pure part shared by main (authority) and renderer (early feedback).
 *
 * Nothing here touches a file. The edit is INSERT-ONLY text surgery on the original text: the new `documents` entries are inserted after the last
 * existing entry (or replace an empty `[]`), every other byte - other front-matter keys, comments, quoting, line endings, BOM, the whole body - stays
 * exactly as it was. A definition whose layout cannot be edited that way is NOT rewritten: the caller is told why and asks for a manual edit.
 * The result is verified by parsing it back: same project, every existing entry unchanged and in order, the new entries exactly as requested.
 */
import { isMap, isSeq, parseDocument } from 'yaml';
import { ANDW_FILE_NAME, extractFrontmatter, parseAndwDefinition } from './andw-definition';
import type { RootSnapshot, SetupTarget } from './model';
import { validateRelativePath } from './relative-path';
import { MAX_SETUP_DOCUMENTS, checkDraft, isMarkdownDocPath, scalar, type SetupDraftDocument } from './setup-create';

/** The parser's own limit for entries in one ANDW.md. */
export const MAX_DEFINED_DOCUMENTS = 2000;
export const MAX_DEFINITION_BYTES = 1024 * 1024;

export type AddCheck = { ok: true; documents: SetupDraftDocument[] } | { ok: false; code: 'invalid-document'; message: string; pointer?: string };

/** Strict validation of an UNTRUSTED list of documents to add (same per-entry rules as a new definition). */
export function checkAddDocuments(input: unknown): AddCheck {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false, code: 'invalid-document', message: '入力の形式が正しくありません。' };
  const keys = Object.keys(input);
  if (keys.some((k) => k !== 'documents')) return { ok: false, code: 'invalid-document', message: '未定義の項目があります。' };
  const documents = (input as { documents?: unknown }).documents;
  if (!Array.isArray(documents) || documents.length === 0) return { ok: false, code: 'invalid-document', message: '追加する文書を1件以上選んでください。', pointer: 'documents' };
  if (documents.length > MAX_SETUP_DOCUMENTS) return { ok: false, code: 'invalid-document', message: `一度に追加できる文書は${MAX_SETUP_DOCUMENTS}件までです。`, pointer: 'documents' };
  const checked = checkDraft({ kind: 'project', name: 'x', id: 'x', documents });
  if (!checked.ok) return { ok: false, code: 'invalid-document', message: checked.message, ...(checked.pointer ? { pointer: checked.pointer } : {}) };
  return { ok: true, documents: checked.draft.documents };
}

// ---- which ANDW.md may take a document -----------------------------------------------------------------------------------------------

const lower = (s: string): string => s.toLowerCase();
const isUnder = (docPath: string, dir: string): boolean => dir === '' || lower(docPath).startsWith(`${lower(dir)}/`);
/** `docPath` relative to the definition directory `dir` ('' = the root). Only meaningful when `isUnder` holds. */
export const relativeTo = (docPath: string, dir: string): string => (dir === '' ? docPath : docPath.slice(dir.length + 1));

export type OwnerResult =
  | { ok: true; target: SetupTarget }
  | { ok: false; reason: 'andw-md' | 'not-markdown' | 'no-owner' | 'ambiguous' | 'invalid-definition' | 'unavailable'; message: string; target?: SetupTarget };

/**
 * The ONE ANDW.md that may be edited for a document, from the folder state alone (no file is read). A Workspace is never edited for a document:
 * only the registered Project whose folder contains the file, and only when that is exactly one. Anything unclear is refused, never guessed.
 * Used by the screen (to decide what to offer) and by main (to re-check the request against a fresh read).
 */
export function resolveDocumentOwner(snapshot: Pick<RootSnapshot, 'kind' | 'setupTargets'> & { setupTruncated?: boolean }, docPath: string): OwnerResult {
  const base = docPath.split('/').pop() ?? docPath;
  if (lower(base) === lower(ANDW_FILE_NAME)) return { ok: false, reason: 'andw-md', message: 'ANDW.md自体は文書として登録しません。' };
  if (!isMarkdownDocPath(docPath)) return { ok: false, reason: 'not-markdown', message: 'Markdown（.md）以外は登録できません。' };
  let owners: SetupTarget[];
  if (snapshot.kind === 'workspace') {
    // The list of Projects may have been cut short (MAX_SETUP_TARGETS): a Project that is not in it could contain this file, so uniqueness
    // cannot be proven. Refuse rather than guess.
    if (snapshot.setupTruncated === true) return { ok: false, reason: 'ambiguous', message: 'このWorkspaceはProjectが多く、一覧が途中までのため、この文書の追加先を一つに確定できません（安全のため追加しません）。ANDW.mdを直接編集してください。' };
    // EVERY registered Project whose folder could contain the file counts - also one that is unavailable / needs review. An unavailable Project's
    // folder is shown as declared (not resolved); it is compared in normalized form. A path that is not a usable relative path never names a folder
    // inside the opened folder, so it cannot contain the file.
    owners = snapshot.setupTargets.filter((t) => {
      if (t.kind !== 'project' || t.targetId === 'root') return false;
      const dir = t.status === 'unavailable' ? (validateRelativePath(t.dirPath).ok ? (validateRelativePath(t.dirPath) as { normalized: string }).normalized : null) : t.dirPath;
      return dir !== null && dir !== '' && isUnder(docPath, dir);
    });
  } else owners = snapshot.setupTargets.filter((t) => t.targetId === 'root');
  if (owners.length === 0) {
    const workspaceRoot = snapshot.kind === 'workspace';
    return { ok: false, reason: 'no-owner', message: workspaceRoot ? 'この文書は、Workspaceに登録されたどのProjectのフォルダにも入っていません。Workspaceには文書を登録しないため、追加先を決められません。Projectのフォルダへ移すか、WorkspaceにProjectを登録してください。' : '追加先のANDW.mdを特定できません。' };
  }
  if (owners.length > 1) return { ok: false, reason: 'ambiguous', message: `この文書は、複数のProject（${owners.map((o) => `「${o.name}」`).slice(0, 4).join('、')}${owners.some((o) => o.status === 'unavailable' || o.status === 'needs-review') ? '。参照できない・要確認のProjectを含みます' : ''}）のフォルダに重なっているため、追加先を一つに決められません（安全のため追加しません）。ANDW.mdを直接編集してください。` };
  const target = owners[0]!;
  if (target.status === 'unavailable') return { ok: false, reason: 'unavailable', message: target.reason ?? '追加先のANDW.mdを参照できません。', target };
  if (target.status === 'needs-review') return { ok: false, reason: 'invalid-definition', message: `追加先のANDW.mdを安全に解釈できないため、ここからは追加できません（${target.reason ?? '内容の確認が必要です'}）。ANDW.mdを直接確認・修正してください。`, target };
  return { ok: true, target };
}

/** What the document screen offers for a document that no registered entry covers. */
export type RegistrationOffer =
  | { mode: 'create'; target: SetupTarget; docPath: string }
  | { mode: 'add'; target: SetupTarget; docPath: string }
  | { mode: 'none'; message: string };

export function offerForDocument(snapshot: Pick<RootSnapshot, 'kind' | 'setupTargets'> & { setupTruncated?: boolean }, docPath: string): RegistrationOffer {
  const owner = resolveDocumentOwner(snapshot, docPath);
  if (!owner.ok) return { mode: 'none', message: owner.message };
  if (owner.target.status === 'unconfigured') return { mode: 'create', target: owner.target, docPath };
  return { mode: 'add', target: owner.target, docPath };
}

// ---- the text edit -------------------------------------------------------------------------------------------------------------------

export type EditResult =
  | { ok: true; text: string; offset: number; removed: string; added: string; line: number }
  | { ok: false; code: 'unsupported-format' | 'too-large' | 'invalid-document'; message: string };

const unsupported = (why: string): EditResult => ({ ok: false, code: 'unsupported-format', message: `このANDW.mdは、書式を変えずに安全に追記できる形ではないため、自動では編集しません（${why}）。手動で（エディターなどで）ANDW.mdを直接編集して文書を追加してください。何も書き込んでいません。` });

const entryLines = (indent: string, docs: SetupDraftDocument[]): string[] => docs.flatMap((d) => [`${indent}- id: ${scalar(d.id)}`, `${indent}  role: ${d.role}`, `${indent}  path: ${scalar(d.path)}`]);

/** Indent of a block sequence entry (the spaces before its dash), or null when the entry does not start on a plain `- ` line. */
function dashIndent(yamlText: string, contentStart: number): string | null {
  const lineStart = yamlText.lastIndexOf('\n', contentStart - 1) + 1;
  const m = /^( *)-[ ]+$/.exec(yamlText.slice(lineStart, contentStart));
  return m ? m[1]! : null;
}

/**
 * The new text of an existing PROJECT ANDW.md with `docs` appended to `documents`. Insert-only: everything outside the inserted (or, for an empty
 * `[]`, replaced) span is byte-identical. Verified by parsing the result back. `original` must be valid UTF-8 text (the caller checks the round trip).
 */
export function addDocumentsToDefinition(original: string, docs: SetupDraftDocument[]): EditResult {
  const before = parseAndwDefinition(original);
  if (before.status !== 'valid' || before.definition.type !== 'project') return unsupported('Projectとして読み込める定義ではありません');
  const oldDef = before.definition;
  if (oldDef.documents.length + docs.length > MAX_DEFINED_DOCUMENTS) return { ok: false, code: 'invalid-document', message: `1つのANDW.mdに登録できる文書は${MAX_DEFINED_DOCUMENTS}件までです。` };
  for (const d of docs) {
    if (oldDef.documents.some((e) => e.id === d.id)) return { ok: false, code: 'invalid-document', message: `文書ID「${d.id}」は、既に登録されています。` };
    if (oldDef.documents.some((e) => e.path !== null && e.path.toLowerCase() === d.path.toLowerCase())) return { ok: false, code: 'invalid-document', message: `「${d.path}」は、既に登録されています。` };
  }

  const bomLen = original.charCodeAt(0) === 0xfeff ? 1 : 0;
  const head = /^---[ \t]*\r?\n/.exec(original.slice(bomLen));
  const fm = extractFrontmatter(original);
  if (!head || !fm) return unsupported('Frontmatterの形が想定外です');
  const yamlStart = bomLen + head[0].length;
  const yamlText = original.slice(yamlStart, yamlStart + fm.yaml.length);
  const eol = head[0].endsWith('\r\n') ? '\r\n' : '\n';

  const doc = parseDocument(yamlText, { schema: 'core', uniqueKeys: true, prettyErrors: false, strict: true });
  const map = doc.contents;
  if (doc.errors.length > 0 || !isMap(map)) return unsupported('YAMLを読み取れません');
  const seq = map.get('documents', true);
  if (!isSeq(seq) || !seq.range) return unsupported('documentsの位置を特定できません');

  let spanStart: number;
  let spanEnd: number;
  let inserted: string;
  if (seq.flow) {
    if (seq.items.length > 0) return unsupported('documentsが [ ] 形式（フロースタイル）で書かれています');
    let start = seq.range[0];
    while (start > 0 && (yamlText[start - 1] === ' ' || yamlText[start - 1] === '\t')) start--;
    const end = seq.range[1];
    if (!/^[ \t]*\[\s*\]$/.test(yamlText.slice(start, end))) return unsupported('空のdocuments内にコメントなどがあります');
    const lineEnd = yamlText.indexOf('\n', end);
    const tail = yamlText.slice(end, lineEnd < 0 ? undefined : lineEnd);
    if (tail.trim() !== '') return unsupported('空のdocumentsの行にコメントなどが続いています');
    spanStart = start;
    spanEnd = end;
    inserted = eol + entryLines('  ', docs).join(eol);
  } else {
    if (seq.items.length === 0) return unsupported('documentsが空のブロックです');
    let indent: string | null = null;
    for (const item of seq.items) {
      const r = (item as { range?: [number, number, number] | null }).range;
      if (!r) return unsupported('文書の項目の位置を特定できません');
      const ind = dashIndent(yamlText, r[0]);
      if (ind === null) return unsupported('文書の項目の書式が標準的ではありません');
      if (indent === null) indent = ind;
      else if (indent !== ind) return unsupported('文書の項目のインデントがそろっていません');
    }
    const last = (seq.items[seq.items.length - 1] as { range: [number, number, number] }).range;
    let end = last[1];
    while (end > 0 && '\r\n \t'.includes(yamlText[end - 1]!)) end--;
    let nl = yamlText.indexOf('\n', end);
    if (nl < 0) return unsupported('documentsの末尾の位置を特定できません');
    if (yamlText[nl - 1] === '\r') nl--;
    spanStart = nl;
    spanEnd = nl;
    inserted = eol + entryLines(indent ?? '', docs).join(eol);
  }

  const offset = yamlStart + spanStart;
  const removed = yamlText.slice(spanStart, spanEnd);
  const text = original.slice(0, offset) + inserted + original.slice(offset + removed.length);

  // Verification 1: nothing outside the span moved.
  if (!text.startsWith(original.slice(0, offset)) || !text.endsWith(original.slice(offset + removed.length)) || text.length !== original.length - removed.length + inserted.length) return unsupported('編集の検証に失敗しました');
  if (Buffer.byteLength(text, 'utf8') > MAX_DEFINITION_BYTES) return { ok: false, code: 'too-large', message: '追記後のANDW.mdが大きすぎます（1MBまで）。何も書き込んでいません。' };
  // Verification 2: parsed back, it says exactly "before + the new entries".
  const after = parseAndwDefinition(text);
  if (after.status !== 'valid' || after.definition.type !== 'project') return unsupported('追記後の定義を検証できませんでした');
  const nd = after.definition;
  const same =
    nd.id === oldDef.id &&
    nd.name === oldDef.name &&
    nd.documents.length === oldDef.documents.length + docs.length &&
    oldDef.documents.every((e, i) => nd.documents[i]?.id === e.id && nd.documents[i]?.role === e.role && nd.documents[i]?.path === e.path && nd.documents[i]?.declaredPath === e.declaredPath) &&
    docs.every((d, i) => {
      const e = nd.documents[oldDef.documents.length + i];
      return e !== undefined && e.id === d.id && e.role === d.role && e.path === d.path && e.declaredPath === d.path;
    });
  if (!same || extractFrontmatter(text)?.body !== fm.body || after.issues.length !== before.issues.length) return unsupported('追記後の定義が想定と一致しません');

  const line = original.slice(0, offset).split('\n').length + 1; // the first added line: the one after the line the span starts on
  return { ok: true, text, offset, removed, added: inserted, line };
}

/** The wizard of the "add" mode may continue only while the live target is still the (configured) Project it was opened for. */
export const ADD_TARGET_CHANGED_MESSAGE = '追加先のProject（ANDW.md）が変わった、または参照できなくなりました。何も書き込んでいません。閉じて、最新の状態を確認してから、もう一度開いてください。';
export function addTargetProblem(opened: { targetId: string; kind: string; dirPath: string; definitionPath: string }, live: { targetId: string; kind: string; dirPath: string; definitionPath: string; status: string } | undefined): string | null {
  if (!live || live.status !== 'configured') return ADD_TARGET_CHANGED_MESSAGE;
  if (live.targetId !== opened.targetId || live.kind !== opened.kind || live.dirPath !== opened.dirPath || live.definitionPath !== opened.definitionPath) return ADD_TARGET_CHANGED_MESSAGE;
  return null;
}

/**
 * The candidates the wizard lists: at most `limit` (the cap is never raised). When the document the wizard was opened from is a valid candidate
 * but would fall beyond the cap, it takes the last slot instead of being dropped (so the clicked document is always in the wizard, pre-selected).
 */
export function limitCandidates(all: readonly string[], limit: number, mustInclude?: string): string[] {
  const head = all.slice(0, limit);
  if (mustInclude === undefined || limit < 1) return head;
  const want = mustInclude.toLowerCase();
  if (head.some((p) => p.toLowerCase() === want)) return head;
  const hit = all.find((p) => p.toLowerCase() === want);
  return hit === undefined ? head : [...all.slice(0, limit - 1), hit];
}
