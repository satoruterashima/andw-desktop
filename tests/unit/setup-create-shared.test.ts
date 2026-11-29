import { describe, expect, it } from 'vitest';
import { parseAndwDefinition } from '../../src/shared/andw-definition';
import { TARGET_CHANGED_MESSAGE, TARGET_UNAVAILABLE_MESSAGE, checkDraft, checkId, checkName, renderAndwMd, suggestId, targetIdentityProblem, type SetupDraft } from '../../src/shared/setup-create';

const render = (d: SetupDraft) => {
  const c = checkDraft(d);
  if (!c.ok) throw new Error(c.message);
  const r = renderAndwMd(c.draft);
  if (!r.ok) throw new Error(r.message);
  return r.text;
};

describe('renderAndwMd (ANDW.md v1 text for a validated draft)', () => {
  it('project with no documents: documents: []', () => {
    const t = render({ kind: 'project', name: 'Demo', id: 'demo', documents: [] });
    expect(t).toBe('---\nandw_version: 1\ntype: project\nid: demo\nname: Demo\ndocuments: []\n---\n\n# Demo\n');
  });
  it('workspace: projects: [] and no documents key', () => {
    expect(render({ kind: 'workspace', name: 'WS', documents: [] })).toBe('---\nandw_version: 1\ntype: workspace\nname: WS\nprojects: []\n---\n\n# WS\n');
  });
  it('role defaults are the caller\'s; every role is kept as given; links are percent-encoded and never invent facts', () => {
    const t = render({ kind: 'project', name: 'P', id: 'p', documents: [{ id: 'a', role: 'other', path: 'docs/a b.md' }, { id: 'b', role: 'requirements', path: 'r.md' }] });
    expect(t).toContain('  - id: a\n    role: other\n    path: "docs/a b.md"');
    expect(t).toContain('    role: requirements');
    expect(t).toContain('- [a](docs/a%20b.md)');
    expect(t).not.toMatch(/テスト|PASS|実装済み/);
  });
  it.each(['true', 'null', '123', 'a: b', '# not a comment', "it's", 'He said "hi"', '日本語の名前', '😀 emoji', 'a'+String.fromCharCode(92)+'b', '- dash', '[x]', '{x}', '& anchor', '* star', '! tag', '%percent', '@at', '`tick`', 'x'.repeat(200)])('name %j survives a YAML round trip exactly', (name) => {
    const t = render({ kind: 'project', name, id: 'p', documents: [] });
    const parsed = parseAndwDefinition(t);
    expect(parsed.status).toBe('valid');
    expect(parsed.status === 'valid' && parsed.definition.name).toBe(name);
  });
  it('a heading with markdown-significant characters is escaped (the title is text, not markup)', () => {
    const esc = (c: string) => String.fromCharCode(92) + c;
    expect(render({ kind: 'project', name: '*x* [y](z) <b>', id: 'p', documents: [] })).toContain(`# ${esc('*')}x${esc('*')} ${esc('[')}y${esc(']')}${esc('(')}z${esc(')')} ${esc('<')}b>`.replace('b>', 'b' + esc('>')));
  });
});

describe('ids that YAML would read as non-strings are quoted', () => {
  it.each(['123', 'true', 'false', 'null', 'no', 'on', '1e3', '0x1f', '0o17', '007', '1-2', 'a-1'])('project id and document id %j stay strings', (id) => {
    const t = render({ kind: 'project', name: 'P', id, documents: [{ id, role: 'other', path: 'a.md' }] });
    const parsed = parseAndwDefinition(t);
    expect(parsed.status).toBe('valid');
    expect(parsed.status === 'valid' && parsed.definition.type === 'project' && [parsed.definition.id, parsed.definition.documents[0]?.id]).toEqual([id, id]);
  });
  it('ordinary ids stay plain (readable)', () => {
    expect(render({ kind: 'project', name: 'P', id: 'my-project', documents: [{ id: 'readme', role: 'other', path: 'README.md' }] })).toContain('id: my-project\nname: P');
  });
});

describe('link destinations (parentheses)', () => {
  it('parentheses and other characters encodeURIComponent leaves alone are percent-encoded; the link decodes back to the exact path', () => {
    const paths = ['docs/a)b.md', 'docs/(x).md', "it's!*.md", 'a b/c#d.md'];
    const t = render({ kind: 'project', name: 'P', id: 'p', documents: paths.map((path, i) => ({ id: `d${i}`, role: 'other' as const, path })) });
    const lines = (t.split('## 文書')[1] ?? '').split('\n').filter((l) => l.startsWith('- ['));
    expect(lines.length).toBe(paths.length);
    for (const [i, line] of lines.entries()) {
      const dest = line.slice(line.indexOf('](') + 2, -1);
      expect(dest).not.toMatch(/[()\s]/);
      expect(decodeURIComponent(dest)).toBe(paths[i]);
    }
  });
});

describe('a retry may only use the target the wizard was opened for', () => {
  const opened = { targetId: 'project:foo', kind: 'project', name: 'foo', dirPath: 'apps/foo', definitionPath: 'apps/foo/ANDW.md' };
  const live = { ...opened, status: 'unconfigured' };
  it('same folder / id / type (only other definitions changed): allowed', () => {
    expect(targetIdentityProblem(opened, live)).toBeNull();
  });
  it('same id, another folder (A): refused with the "folder changed" message, never re-pointed', () => {
    expect(targetIdentityProblem(opened, { ...live, dirPath: 'apps/bar', definitionPath: 'apps/bar/ANDW.md' })).toBe(TARGET_CHANGED_MESSAGE);
    expect(targetIdentityProblem(opened, { ...live, definitionPath: 'apps/foo/other/ANDW.md' })).toBe(TARGET_CHANGED_MESSAGE);
  });
  it('type or name changed: refused (no mixing of the old and new display)', () => {
    expect(targetIdentityProblem(opened, { ...live, kind: 'workspace' })).toBe(TARGET_CHANGED_MESSAGE);
    expect(targetIdentityProblem(opened, { ...live, name: 'renamed' })).toBe(TARGET_CHANGED_MESSAGE);
    expect(targetIdentityProblem(opened, { ...live, targetId: 'project:other' })).toBe(TARGET_CHANGED_MESSAGE);
  });
  it('removed from the registration, or configured / needs-review / unavailable now: refused', () => {
    expect(targetIdentityProblem(opened, undefined)).toBe(TARGET_UNAVAILABLE_MESSAGE);
    for (const status of ['configured', 'needs-review', 'unavailable']) expect(targetIdentityProblem(opened, { ...live, status })).toBe(TARGET_UNAVAILABLE_MESSAGE);
  });
});

describe('validation never converts', () => {
  it('names', () => {
    expect(checkName('ok')).toBeNull();
    for (const bad of ['', '  ', ' x', 'x ', 'a\nb', 'a\tb', 'x'.repeat(201), 'a\u2028b', 'a\u0085b', '\ud800x']) expect(checkName(bad), JSON.stringify(bad)).not.toBeNull();
  });
  it('ids', () => {
    expect(checkId('a-1')).toBeNull();
    for (const bad of ['', 'A', 'a_b', '-a', 'a-', 'a b', 'あ', 'a'.repeat(129)]) expect(checkId(bad), bad).not.toBeNull();
  });
  it('suggestions are suggestions: valid or the fallback', () => {
    expect(suggestId('My Project_01', 'project')).toBe('my-project-01');
    expect(suggestId('日本語', 'project')).toBe('project');
    expect(suggestId('---', 'doc')).toBe('doc');
  });
});
