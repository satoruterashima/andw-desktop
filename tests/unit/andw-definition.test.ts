import { describe, expect, it } from 'vitest';
import { extractFrontmatter, parseAndwDefinition, stripFrontmatter } from '../../src/shared/andw-definition';

const project = (body: string) => `---\nandw_version: 1\ntype: project\nid: demo\nname: デモ\n${body}---\n# Demo\n`;

describe('extractFrontmatter', () => {
  it('handles CRLF and BOM', () => {
    const fm = extractFrontmatter('﻿---\r\nandw_version: 1\r\n---\r\n# body');
    expect(fm?.yaml).toBe('andw_version: 1\r\n');
    expect(fm?.body).toBe('# body');
  });
  it('returns null without a leading block', () => {
    expect(extractFrontmatter('# title\n---\na: 1\n---')).toBeNull();
    expect(stripFrontmatter('# title')).toBe('# title');
  });
});

describe('parseAndwDefinition — project', () => {
  it('parses a valid project and normalizes paths', () => {
    const result = parseAndwDefinition(project('documents:\n  - id: req\n    role: requirements\n    path: ./docs/req.md\n'));
    expect(result.status).toBe('valid');
    if (result.status !== 'valid' || result.definition.type !== 'project') throw new Error('unexpected');
    expect(result.definition.documents).toEqual([{ id: 'req', role: 'requirements', path: 'docs/req.md', declaredPath: './docs/req.md' }]);
    expect(result.issues).toEqual([]);
  });

  it('keeps the definition but blocks unsafe document paths with warnings', () => {
    const result = parseAndwDefinition(
      project('documents:\n  - id: ok\n    role: other\n    path: a.md\n  - id: bad\n    role: other\n    path: ../x.md\n  - id: unc\n    role: other\n    path: "//srv/x.md"\n'),
    );
    expect(result.status).toBe('valid');
    if (result.status !== 'valid' || result.definition.type !== 'project') throw new Error('unexpected');
    expect(result.definition.documents.map((d) => d.path)).toEqual(['a.md', null, null]);
    expect(result.issues.map((i) => i.code)).toEqual(['path-parent-segment', 'path-absolute']);
    expect(result.issues.every((i) => i.severity === 'warning')).toBe(true);
  });

  it('rejects non-markdown document paths', () => {
    const result = parseAndwDefinition(project('documents:\n  - id: x\n    role: other\n    path: docs/x.txt\n'));
    expect(result.status).toBe('valid');
    if (result.status !== 'valid' || result.definition.type !== 'project') throw new Error('unexpected');
    expect(result.definition.documents[0]?.path).toBeNull();
    expect(result.issues[0]?.code).toBe('not-markdown');
  });

  it.each([
    ['unsupported version', '---\nandw_version: 2\ntype: project\nid: a\nname: A\ndocuments: []\n---', 'version-unsupported'],
    ['missing version', '---\ntype: project\nid: a\nname: A\ndocuments: []\n---', 'version-required'],
    ['string version', '---\nandw_version: "1"\ntype: project\nid: a\nname: A\ndocuments: []\n---', 'version-unsupported'],
    ['bad type', '---\nandw_version: 1\ntype: folder\nname: A\n---', 'type-invalid'],
    ['empty name', '---\nandw_version: 1\ntype: project\nid: a\nname: "  "\ndocuments: []\n---', 'name-required'],
    ['bad id', '---\nandw_version: 1\ntype: project\nid: Bad_ID\nname: A\ndocuments: []\n---', 'id-format'],
    ['unknown key', '---\nandw_version: 1\ntype: project\nid: a\nname: A\ndocuments: []\nextra: 1\n---', 'unknown-key'],
    ['missing documents', '---\nandw_version: 1\ntype: project\nid: a\nname: A\n---', 'documents-required'],
    ['unknown role', '---\nandw_version: 1\ntype: project\nid: a\nname: A\ndocuments:\n  - id: x\n    role: magic\n    path: x.md\n---', 'role-invalid'],
    ['duplicate id', '---\nandw_version: 1\ntype: project\nid: a\nname: A\ndocuments:\n  - id: x\n    role: other\n    path: x.md\n  - id: x\n    role: other\n    path: y.md\n---', 'duplicate-id'],
    ['duplicate key', '---\nandw_version: 1\nandw_version: 1\ntype: project\nid: a\nname: A\ndocuments: []\n---', 'yaml-syntax'],
    ['yaml anchor', '---\nandw_version: 1\ntype: project\nid: a\nname: &n A\ndocuments: []\nx: *n\n---', 'yaml-anchor'],
    ['custom tag', '---\nandw_version: 1\ntype: project\nid: a\nname: !!js/function A\ndocuments: []\n---', 'yaml-warning'],
    ['broken yaml', '---\nandw_version: 1\ntype: [project\n---', 'yaml-syntax'],
    ['no frontmatter', '# just markdown', 'no-frontmatter'],
    ['array root', '---\n- a\n- b\n---', 'not-an-object'],
  ])('invalid: %s', (_label, text, code) => {
    const result = parseAndwDefinition(text);
    expect(result.status).toBe('invalid');
    expect(result.issues.map((i) => i.code)).toContain(code);
  });
});

describe('parseAndwDefinition — workspace', () => {
  it('parses projects', () => {
    const result = parseAndwDefinition('---\nandw_version: 1\ntype: workspace\nname: WS\nprojects:\n  - id: a\n    path: ./A\n  - id: b\n    path: "../B"\n---\n');
    expect(result.status).toBe('valid');
    if (result.status !== 'valid' || result.definition.type !== 'workspace') throw new Error('unexpected');
    expect(result.definition.projects).toEqual([
      { id: 'a', path: 'A', declaredPath: './A' },
      { id: 'b', path: null, declaredPath: '../B' },
    ]);
  });
  it('rejects duplicate project ids', () => {
    const result = parseAndwDefinition('---\nandw_version: 1\ntype: workspace\nname: WS\nprojects:\n  - id: a\n    path: A\n  - id: a\n    path: B\n---\n');
    expect(result.status).toBe('invalid');
  });
});
