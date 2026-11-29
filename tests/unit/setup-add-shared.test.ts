import { describe, expect, it } from 'vitest';
import { parseAndwDefinition } from '../../src/shared/andw-definition';
import { addDocumentsToDefinition, checkAddDocuments, limitCandidates, offerForDocument, resolveDocumentOwner } from '../../src/shared/setup-add';
import type { RootKind, SetupStatus, SetupTarget } from '../../src/shared/model';

const doc = (id: string, path: string, role: 'other' | 'plan' = 'other') => ({ id, role, path });
const ok = (text: string, docs = [doc('new-doc', 'new.md')]) => {
  const r = addDocumentsToDefinition(text, docs);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r;
};

const BASE = `---\nandw_version: 1\ntype: project\nid: demo\nname: Demo\ndocuments:\n  - id: one\n    role: overview\n    path: one.md\n  - id: two\n    role: plan\n    path: sub/two.md\n---\n\n# Demo\n\nbody text\n`;

describe('addDocumentsToDefinition (insert-only)', () => {
  it('appends after the last entry and changes nothing else', () => {
    const r = ok(BASE);
    expect(r.text).toBe(BASE.replace('    path: sub/two.md\n', '    path: sub/two.md\n  - id: new-doc\n    role: other\n    path: new.md\n'));
    expect(r.removed).toBe('');
    const p = parseAndwDefinition(r.text);
    expect(p.status).toBe('valid');
    if (p.status === 'valid' && p.definition.type === 'project') expect(p.definition.documents.map((d) => d.id)).toEqual(['one', 'two', 'new-doc']);
  });

  it('keeps comments, unknown ordering, quoting, BOM and the whole body byte for byte', () => {
    const text = `﻿---\n# top comment\nandw_version: 1   # version\ntype: project\nid: "demo"\nname: 'Demo 日本語'\n\ndocuments:   # the list\n  # first\n  - id: one\n    role: overview\n    path: "one.md"   # trailing\n\n  - id: two\n    role: plan\n    path: sub/two.md # last one\n---\n\n# Body\n\n- [x](one.md)\n日本語の本文\n`;
    const r = ok(text, [doc('uns', '資料/unk.md', 'plan')]);
    expect(r.text.startsWith('﻿---\n# top comment')).toBe(true);
    expect(r.text).toContain('    path: sub/two.md # last one\n  - id: uns\n    role: plan\n    path: "資料/unk.md"\n---\n');
    const stripped = r.text.replace(r.added, '');
    expect(stripped).toBe(text);
    expect(r.text.endsWith('---\n\n# Body\n\n- [x](one.md)\n日本語の本文\n')).toBe(true);
  });

  it('keeps CRLF line endings and uses them for the new lines', () => {
    const text = BASE.replace(/\n/g, '\r\n');
    const r = ok(text);
    expect(r.added).toBe('\r\n  - id: new-doc\r\n    role: other\r\n    path: new.md');
    expect(r.text.replace(r.added, '')).toBe(text);
    expect(/(?<!\r)\n/.test(r.text)).toBe(false);
  });

  it('follows the indentation of the existing entries (no indent / 4 spaces)', () => {
    const flat = BASE.replace(/\n  - id/g, '\n- id').replace(/\n    role/g, '\n  role').replace(/\n    path/g, '\n  path');
    expect(ok(flat).added).toBe('\n- id: new-doc\n  role: other\n  path: new.md');
    const wide = BASE.replace(/\n  - id/g, '\n    - id').replace(/\n    role/g, '\n      role').replace(/\n    path/g, '\n      path');
    expect(ok(wide).added).toBe('\n    - id: new-doc\n      role: other\n      path: new.md');
  });

  it('replaces only an empty [] and keeps the rest', () => {
    const text = '---\nandw_version: 1\ntype: project\nid: demo\nname: Demo\ndocuments: []\n---\n\n# Demo\n';
    const r = ok(text, [doc('a', 'a.md'), doc('b', 'b.md', 'plan')]);
    expect(r.removed).toBe(' []');
    expect(r.text).toBe('---\nandw_version: 1\ntype: project\nid: demo\nname: Demo\ndocuments:\n  - id: a\n    role: other\n    path: a.md\n  - id: b\n    role: plan\n    path: b.md\n---\n\n# Demo\n');
  });

  it('refuses (never rewrites) layouts it cannot edit without reformatting', () => {
    const flow = '---\nandw_version: 1\ntype: project\nid: demo\nname: Demo\ndocuments: [{id: one, role: other, path: one.md}]\n---\n';
    const r = addDocumentsToDefinition(flow, [doc('x', 'x.md')]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('unsupported-format');
    const commented = '---\nandw_version: 1\ntype: project\nid: demo\nname: Demo\ndocuments: [] # none yet\n---\n';
    expect(addDocumentsToDefinition(commented, [doc('x', 'x.md')]).ok).toBe(false);
    const workspace = '---\nandw_version: 1\ntype: workspace\nname: W\nprojects: []\n---\n';
    expect(addDocumentsToDefinition(workspace, [doc('x', 'x.md')]).ok).toBe(false);
    expect(addDocumentsToDefinition('no front matter', [doc('x', 'x.md')]).ok).toBe(false);
  });

  it('refuses duplicates of an existing id or path (case-insensitive path) and the 2000 limit', () => {
    expect(addDocumentsToDefinition(BASE, [doc('one', 'zzz.md')]).ok).toBe(false);
    expect(addDocumentsToDefinition(BASE, [doc('zzz', 'ONE.md')]).ok).toBe(false);
    const many = Array.from({ length: 1999 }, (_, i) => `  - id: d${i}\n    role: other\n    path: d${i}.md\n`).join('');
    const text = `---\nandw_version: 1\ntype: project\nid: demo\nname: Demo\ndocuments:\n${many}---\n`;
    expect(addDocumentsToDefinition(text, [doc('a', 'a.md')]).ok).toBe(true);
    expect(addDocumentsToDefinition(text, [doc('a', 'a.md'), doc('b', 'b.md')]).ok).toBe(false);
  });

  it('quotes ids / paths that YAML would read as another type', () => {
    const r = ok(BASE, [doc('123', '2024.md'), doc('true', 'null.md')]);
    const p = parseAndwDefinition(r.text);
    expect(p.status).toBe('valid');
    if (p.status === 'valid' && p.definition.type === 'project') {
      expect(p.definition.documents.slice(2).map((d) => [d.id, d.path])).toEqual([['123', '2024.md'], ['true', 'null.md']]);
    }
  });

  it('reports the first added line', () => {
    expect(ok(BASE).line).toBe(BASE.split('\n').findIndex((l) => l === '    path: sub/two.md') + 2);
  });
});

describe('checkAddDocuments', () => {
  it('needs at least one valid entry and rejects extra keys', () => {
    expect(checkAddDocuments({ documents: [] }).ok).toBe(false);
    expect(checkAddDocuments({ documents: [doc('a', 'a.md')], path: 'x' }).ok).toBe(false);
    expect(checkAddDocuments({ documents: [doc('a', '../a.md')] }).ok).toBe(false);
    expect(checkAddDocuments({ documents: [doc('a', 'ANDW.md')] }).ok).toBe(false);
    expect(checkAddDocuments({ documents: [doc('a', 'a.md'), doc('a', 'b.md')] }).ok).toBe(false);
    expect(checkAddDocuments({ documents: [doc('a', 'a.md')] }).ok).toBe(true);
  });
});

const target = (targetId: string, kind: RootKind, dirPath: string, status: SetupStatus, name = targetId): SetupTarget => ({ targetId, kind, name, dirPath, definitionPath: dirPath ? `${dirPath}/ANDW.md` : 'ANDW.md', status, fingerprint: 'f'.repeat(64), reason: status === 'configured' ? null : '理由' });

describe('document owner (which ANDW.md may take a document)', () => {
  it('quick view without ANDW.md: create; project root: add; needs-review: none', () => {
    expect(offerForDocument({ kind: 'quick', setupTargets: [target('root', 'quick', '', 'unconfigured')] }, 'a.md').mode).toBe('create');
    expect(offerForDocument({ kind: 'project', setupTargets: [target('root', 'project', '', 'configured')] }, 'a.md').mode).toBe('add');
    const bad = offerForDocument({ kind: 'quick', setupTargets: [target('root', 'quick', '', 'needs-review')] }, 'a.md');
    expect(bad.mode).toBe('none');
  });
  it('workspace: exactly the registered project that contains the file; never the workspace itself', () => {
    const ws = { kind: 'workspace' as const, setupTargets: [target('root', 'workspace', '', 'configured'), target('project:a', 'project', 'proj-a', 'configured'), target('project:b', 'project', 'proj-b', 'configured')] };
    const hit = resolveDocumentOwner(ws, 'proj-a/docs/x.md');
    expect(hit.ok && hit.target.targetId).toBe('project:a');
    expect(resolveDocumentOwner(ws, 'loose.md').ok).toBe(false); // workspace root file
    expect(resolveDocumentOwner(ws, 'proj-aa/x.md').ok).toBe(false); // prefix of a name is not a folder match
    expect(resolveDocumentOwner(ws, 'PROJ-A/x.md').ok).toBe(true); // Windows is case-insensitive
  });
  it('nested projects are ambiguous; an unreadable project is refused; an unconfigured project offers creation', () => {
    const nested = { kind: 'workspace' as const, setupTargets: [target('project:a', 'project', 'a', 'configured'), target('project:ab', 'project', 'a/b', 'configured')] };
    const amb = resolveDocumentOwner(nested, 'a/b/x.md');
    expect(amb.ok).toBe(false);
    if (!amb.ok) expect(amb.reason).toBe('ambiguous');
    const ws = { kind: 'workspace' as const, setupTargets: [target('project:a', 'project', 'a', 'needs-review'), target('project:c', 'project', 'c', 'unconfigured')] };
    expect(offerForDocument(ws, 'a/x.md').mode).toBe('none');
    expect(offerForDocument(ws, 'c/x.md').mode).toBe('create');
  });
  it('an UNAVAILABLE nested Project is still a candidate owner: the parent never takes its file', () => {
    const ws = { kind: 'workspace' as const, setupTargets: [target('project:a', 'project', 'a', 'configured'), target('project:inner', 'project', 'a/inner', 'unavailable')] };
    const r = resolveDocumentOwner(ws, 'a/inner/x.md');
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.reason).toBe('ambiguous'); expect(r.message).toContain('参照できない'); }
    expect(offerForDocument(ws, 'a/inner/x.md').mode).toBe('none');
    expect(resolveDocumentOwner(ws, 'a/other/x.md').ok).toBe(true); // a file the inner folder cannot hold is still the parent's
    // the declared path of an unavailable Project is compared in normalized form
    const odd = { kind: 'workspace' as const, setupTargets: [target('project:a', 'project', 'a', 'configured'), target('project:inner', 'project', './a/inner/', 'unavailable')] };
    expect(resolveDocumentOwner(odd, 'a/inner/x.md').ok).toBe(false);
    // an unusable declared path never names a folder inside the opened folder
    const bad = { kind: 'workspace' as const, setupTargets: [target('project:a', 'project', 'a', 'configured'), target('project:x', 'project', '../elsewhere', 'unavailable')] };
    expect(resolveDocumentOwner(bad, 'a/x.md').ok).toBe(true);
  });
  it('a nested Project that needs review makes the owner ambiguous', () => {
    const ws = { kind: 'workspace' as const, setupTargets: [target('project:a', 'project', 'a', 'configured'), target('project:inner', 'project', 'a/inner', 'needs-review')] };
    const r = resolveDocumentOwner(ws, 'a/inner/x.md');
    expect(!r.ok && r.reason).toBe('ambiguous');
  });
  it('a truncated Project list cannot prove uniqueness: refused for every document', () => {
    const ws = { kind: 'workspace' as const, setupTruncated: true, setupTargets: [target('project:a', 'project', 'a', 'configured')] };
    const r = resolveDocumentOwner(ws, 'a/x.md');
    expect(!r.ok && r.reason).toBe('ambiguous');
    expect(!r.ok && r.message).toContain('途中まで');
    expect(resolveDocumentOwner({ ...ws, setupTruncated: false }, 'a/x.md').ok).toBe(true);
  });
  it('ANDW.md itself and non-markdown are never offered', () => {
    const ws = { kind: 'project' as const, setupTargets: [target('root', 'project', '', 'configured')] };
    expect(offerForDocument(ws, 'sub/ANDW.md').mode).toBe('none');
    expect(offerForDocument(ws, 'a.txt').mode).toBe('none');
  });
});

describe('limitCandidates (the cap stays, the clicked document is never cut off)', () => {
  const all = Array.from({ length: 600 }, (_, i) => `d${String(i).padStart(3, '0')}.md`);
  it('keeps the first N and never exceeds N', () => {
    expect(limitCandidates(all, 500)).toHaveLength(500);
    expect(limitCandidates(all, 500, 'd010.md')).toEqual(all.slice(0, 500));
  });
  it('a document beyond the cap takes the last slot (case-insensitive); the total stays N', () => {
    const r = limitCandidates(all, 500, 'D555.MD');
    expect(r).toHaveLength(500);
    expect(r.slice(0, 499)).toEqual(all.slice(0, 499));
    expect(r[499]).toBe('d555.md');
  });
  it('a document that is not a candidate is not invented', () => {
    expect(limitCandidates(all, 500, 'missing.md')).toEqual(all.slice(0, 500));
    expect(limitCandidates(all.slice(0, 3), 500, 'd001.md')).toEqual(all.slice(0, 3));
  });
});
