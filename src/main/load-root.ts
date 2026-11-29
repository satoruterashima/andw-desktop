/**
 * Builds a RootSnapshot for a selected folder: ANDW.md detection
 * (workspace / project / none) plus the physical Markdown tree.
 * Read-only. No Electron imports (integration-tested).
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ANDW_FILE_NAME, parseAndwDefinition, type AndwDefinition } from '../shared/andw-definition';
import { MAX_SETUP_TARGETS, type DocumentEntryView, type Issue, type ProjectView, type RootKind, type RootSnapshot, type SetupStatus, type SetupTarget } from '../shared/model';
import { joinRelative } from '../shared/relative-path';
import { readHeadingTitle, resolveInsideRoot } from './safe-fs';
import { scanMarkdownTree, type ScanLimits, DEFAULT_SCAN_LIMITS } from './scan';

const MAX_DEFINITION_BYTES = 1024 * 1024;
const MAX_TITLE_READS = 400;

type DefinitionRead =
  | { kind: 'absent' }
  | { kind: 'blocked'; issue: Issue }
  | { kind: 'parsed'; result: ReturnType<typeof parseAndwDefinition>; hash: string };

async function readDefinition(realRoot: string, dirRel: string): Promise<DefinitionRead> {
  const rel = joinRelative(dirRel, ANDW_FILE_NAME);
  const resolved = await resolveInsideRoot(realRoot, rel);
  if (!resolved.ok) {
    if (resolved.code === 'not-found') return { kind: 'absent' };
    return { kind: 'blocked', issue: { code: `definition-${resolved.code}`, severity: 'error', message: '選択したフォルダの外を指すANDW.mdは読み込みません。', source: rel } };
  }
  try {
    const stat = await fs.stat(resolved.realPath);
    if (!stat.isFile()) return { kind: 'absent' };
    if (stat.size > MAX_DEFINITION_BYTES) {
      return { kind: 'blocked', issue: { code: 'definition-too-large', severity: 'error', message: 'ANDW.mdが大きすぎます（1MBまで）。', source: rel } };
    }
    const bytes = await fs.readFile(resolved.realPath);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const result = parseAndwDefinition(bytes.toString('utf8'));
    for (const i of result.issues) i.source = rel;
    return { kind: 'parsed', result, hash };
  } catch {
    return { kind: 'blocked', issue: { code: 'definition-read-failed', severity: 'error', message: 'ANDW.mdを読み込めませんでした。', source: rel } };
  }
}

async function buildProjectView(
  realRoot: string,
  dirRel: string,
  definition: Extract<AndwDefinition, { type: 'project' }>,
  baseIssues: Issue[],
  titleBudget: { remaining: number },
): Promise<ProjectView> {
  const issues = [...baseIssues];
  const definitionPath = joinRelative(dirRel, ANDW_FILE_NAME);
  const documents: DocumentEntryView[] = [];
  for (const [index, doc] of definition.documents.entries()) {
    if (doc.path === null) {
      documents.push({ id: doc.id, role: doc.role, path: '', declaredPath: doc.declaredPath, state: 'blocked' });
      continue;
    }
    const rel = joinRelative(dirRel, doc.path);
    const resolved = await resolveInsideRoot(realRoot, rel);
    if (!resolved.ok) {
      const blocked = resolved.code !== 'not-found';
      issues.push({
        code: blocked ? 'document-outside-root' : 'document-missing',
        severity: 'warning',
        message: blocked
          ? `「${doc.declaredPath}」は選択したフォルダの外を指しているため読み込みません。`
          : `「${doc.declaredPath}」が見つかりません。ANDW.mdの記載を確認してください。`,
        pointer: `documents[${index}].path`,
        source: definitionPath,
      });
      documents.push({ id: doc.id, role: doc.role, path: blocked ? '' : rel, declaredPath: doc.declaredPath, state: blocked ? 'blocked' : 'missing' });
      continue;
    }
    let title: string | undefined;
    if (titleBudget.remaining-- > 0) title = await readHeadingTitle(resolved.realPath);
    const view: DocumentEntryView = { id: doc.id, role: doc.role, path: resolved.normalized, declaredPath: doc.declaredPath, state: 'ok' };
    if (title) view.title = title;
    documents.push(view);
  }
  const status = issues.some((i) => i.severity === 'error') ? 'error' : issues.length > 0 ? 'warning' : 'ok';
  return { id: definition.id, name: definition.name, dirPath: dirRel, status, issues, documents };
}

export interface LoadRootOptions {
  rootId: string;
  realRoot: string;
  scanLimits?: ScanLimits;
  /** Only the definitions are read: no tree scan, no title reads (used to re-check a setup target right before copying). */
  definitionsOnly?: boolean;
}

/** The part of a definition read that identifies its state for the fingerprint (never any content). */
const readToken = (r: DefinitionRead): string => (r.kind === 'parsed' ? `parsed:${r.hash}` : r.kind === 'blocked' ? `blocked:${r.issue.code}` : 'absent');
const fingerprintOf = (t: Omit<SetupTarget, 'fingerprint'>, ...extra: string[]): string => createHash('sha256').update(JSON.stringify([t.kind, t.name, t.dirPath, t.definitionPath, t.status, t.reason, ...extra])).digest('hex');

const NEEDS_REVIEW_CODES = new Set(['definition-too-large', 'definition-read-failed']);
/** A blocked definition read is "exists but unreadable / too big" (needs review) or "points outside the root" (unavailable). */
const blockedStatus = (issue: Issue): SetupStatus => (NEEDS_REVIEW_CODES.has(issue.code) ? 'needs-review' : 'unavailable');
const firstMessage = (issues: Issue[], fallback: string): string => issues.find((i) => i.severity === 'error')?.message ?? issues[0]?.message ?? fallback;

export async function loadRoot({ rootId, realRoot, scanLimits = DEFAULT_SCAN_LIMITS, definitionsOnly = false }: LoadRootOptions): Promise<RootSnapshot> {
  const folderName = path.basename(realRoot) || realRoot;
  const scan = definitionsOnly ? { tree: [], fileCount: 0, truncated: false } : await scanMarkdownTree(realRoot, scanLimits);
  const setupTargets: SetupTarget[] = [];
  let setupTruncated = false;
  const addTarget = (t: Omit<SetupTarget, 'fingerprint'>, ...extra: string[]): void => {
    if (setupTargets.length >= MAX_SETUP_TARGETS) setupTruncated = true;
    else setupTargets.push({ ...t, fingerprint: fingerprintOf(t, ...extra) });
  };
  const rootTarget = (kind: RootKind, name: string, status: SetupStatus, reason: string | null): Omit<SetupTarget, 'fingerprint'> => ({ targetId: 'root', kind, name, dirPath: '', definitionPath: ANDW_FILE_NAME, status, reason });
  const base = {
    rootId,
    folderName,
    tree: scan.tree,
    markdownFileCount: scan.fileCount,
    treeTruncated: scan.truncated,
    loadedAt: new Date().toISOString(),
  };
  const titleBudget = { remaining: definitionsOnly ? 0 : MAX_TITLE_READS };

  const read = await readDefinition(realRoot, '');
  if (read.kind === 'absent') {
    addTarget(rootTarget('quick', folderName, 'unconfigured', 'このフォルダにはANDW.mdがありません。'), readToken(read));
    return { ...base, setupTargets, setupTruncated, kind: 'quick', title: folderName, definition: { status: 'absent', issues: [] }, projects: [] };
  }
  if (read.kind === 'blocked') {
    addTarget(rootTarget('quick', folderName, blockedStatus(read.issue), read.issue.message), readToken(read));
    return { ...base, setupTargets, setupTruncated, kind: 'quick', title: folderName, definition: { status: 'invalid', issues: [read.issue] }, projects: [] };
  }
  if (read.result.status === 'invalid') {
    addTarget(rootTarget('quick', folderName, 'needs-review', firstMessage(read.result.issues, 'ANDW.mdを解釈できませんでした。')), readToken(read));
    return { ...base, setupTargets, setupTruncated, kind: 'quick', title: folderName, definition: { status: 'invalid', issues: read.result.issues }, projects: [] };
  }

  const definition = read.result.definition;
  if (definition.type === 'project') {
    const project = await buildProjectView(realRoot, '', definition, [], titleBudget);
    addTarget(rootTarget('project', definition.name, 'configured', null), readToken(read));
    return { ...base, setupTargets, setupTruncated, kind: 'project', title: definition.name, definition: { status: 'valid', issues: read.result.issues }, projects: [project] };
  }

  const projects: ProjectView[] = [];
  addTarget(rootTarget('workspace', definition.name, 'configured', null), readToken(read));
  for (const [index, ref] of definition.projects.entries()) {
    const pointer = `projects[${index}].path`;
    const targetId = `project:${ref.id}`;
    let childToken = '-'; // the state of the Project's own ANDW.md, set once it was read (the registering Workspace definition is part of every child fingerprint)
    const child = (dirPath: string, name: string, status: SetupStatus, reason: string | null): void =>
      addTarget({ targetId, kind: 'project', name, dirPath, definitionPath: joinRelative(dirPath, ANDW_FILE_NAME), status, reason }, readToken(read), ref.declaredPath, childToken);
    const fail = (code: string, message: string, dirPath = '', status: SetupStatus = 'needs-review'): void => {
      child(dirPath || (ref.path ?? ref.declaredPath), ref.id, status, message);
      projects.push({ id: ref.id, name: ref.id, dirPath, status: 'error', issues: [{ code, severity: 'error', message, pointer, source: ANDW_FILE_NAME }], documents: [] });
    };
    if (ref.path === null) {
      fail('project-path-rejected', `Project「${ref.id}」のパス「${ref.declaredPath}」は安全でないため読み込みません。`, '', 'unavailable');
      continue;
    }
    const resolved = await resolveInsideRoot(realRoot, ref.path);
    if (!resolved.ok) {
      fail(
        resolved.code === 'not-found' ? 'project-dir-missing' : 'project-outside-root',
        resolved.code === 'not-found'
          ? `Project「${ref.id}」のフォルダ「${ref.declaredPath}」が見つかりません。`
          : `Project「${ref.id}」のフォルダは選択したフォルダの外を指しているため読み込みません。`,
        '',
        'unavailable',
      );
      continue;
    }
    const childRead = await readDefinition(realRoot, resolved.normalized);
    childToken = readToken(childRead);
    const childPath = joinRelative(resolved.normalized, ANDW_FILE_NAME);
    if (childRead.kind === 'absent') {
      fail('project-definition-missing', `Project「${ref.id}」のフォルダにANDW.mdがありません（${childPath}）。`, resolved.normalized, 'unconfigured');
      continue;
    }
    if (childRead.kind === 'blocked') {
      child(resolved.normalized, ref.id, blockedStatus(childRead.issue), childRead.issue.message);
      projects.push({ id: ref.id, name: ref.id, dirPath: resolved.normalized, status: 'error', issues: [childRead.issue], documents: [] });
      continue;
    }
    if (childRead.result.status === 'invalid') {
      child(resolved.normalized, ref.id, 'needs-review', firstMessage(childRead.result.issues, 'ANDW.mdを解釈できませんでした。'));
      projects.push({ id: ref.id, name: ref.id, dirPath: resolved.normalized, status: 'error', issues: childRead.result.issues, documents: [] });
      continue;
    }
    const childDef = childRead.result.definition;
    if (childDef.type !== 'project') {
      fail('project-type-mismatch', `「${childPath}」はtype: projectではありません。WorkspaceのネストはP0では扱いません。`, resolved.normalized);
      continue;
    }
    if (childDef.id !== ref.id) {
      fail('project-id-mismatch', `Workspaceに登録したid「${ref.id}」と、Project側のid「${childDef.id}」が一致しません。`, resolved.normalized);
      continue;
    }
    child(resolved.normalized, childDef.name, 'configured', null);
    projects.push(await buildProjectView(realRoot, resolved.normalized, childDef, childRead.result.issues, titleBudget));
  }

  return { ...base, setupTargets, setupTruncated, kind: 'workspace', title: definition.name, definition: { status: 'valid', issues: read.result.issues }, projects };
}
