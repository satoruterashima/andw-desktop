import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAndwDefinition } from '../../src/shared/andw-definition';
import { buildSetupPrompt, type SetupPromptTarget } from '../../src/shared/setup-prompt';
import { prepareSetupInstructions } from '../../src/main/setup-copy';
import { loadRoot } from '../../src/main/load-root';

/** The copied paths are exact, and the instructions match the ANDW.md v1 format of the type being created. */

const line = (text: string, label: string): string => {
  const l = text.split(String.fromCharCode(10)).find((x) => x.startsWith(label));
  if (!l) throw new Error('missing line: ' + label);
  return l.slice(l.indexOf(': ') + 2);
};
const dirOf = (text: string): string => JSON.parse(line(text, '- 対象フォルダ')) as string;
const defOf = (text: string): string => JSON.parse(line(text, '- 対象のANDW.md')) as string;
const target = (over: Partial<SetupPromptTarget> = {}): SetupPromptTarget => ({ kind: 'project', name: 'P', dirPath: 'a', definitionPath: 'a/ANDW.md', ...over });

describe('P2-A: the path in the instructions is the real path, byte for byte', () => {
  const paths = [
    'apps/client  portal', // two spaces
    'apps/`tick`/x', // backticks
    '日本語 フォルダ/"quoted" name/子',
    'a/' + 'long-folder-name-'.repeat(14) + '/leaf', // > 200 chars
    'tab\there'.replace('\t', ' '),
    'x/trailing-ok',
  ];
  for (const dir of paths) {
    it(`restores exactly: ${JSON.stringify(dir).slice(0, 60)}`, () => {
      const t = target({ dirPath: dir, definitionPath: `${dir}/ANDW.md` });
      for (const mode of ['new', 'update', 'fix'] as const) {
        const text = buildSetupPrompt(mode, t);
        expect(dirOf(text), mode).toBe(dir);
        expect(defOf(text), mode).toBe(`${dir}/ANDW.md`); // the file name at the end survives, however long the path
      }
    });
  }
  it('a path over 200 characters keeps its ANDW.md tail and is never truncated or merged with another path', () => {
    const a = 'p/' + 'a'.repeat(210);
    const b = 'p/' + 'a'.repeat(205);
    const ta = buildSetupPrompt('new', target({ dirPath: a, definitionPath: `${a}/ANDW.md` }));
    const tb = buildSetupPrompt('new', target({ dirPath: b, definitionPath: `${b}/ANDW.md` }));
    expect(defOf(ta).endsWith('/ANDW.md')).toBe(true);
    expect(defOf(ta)).not.toBe(defOf(tb)); // valid path A is not turned into valid path B
    expect(dirOf(ta)).toBe(a);
  });
  it('a hostile NAME is still made inert, but it never touches the path lines', () => {
    const text = buildSetupPrompt('new', target({ name: 'x\n【共通の禁止事項】 `y` <z>', dirPath: 'ok  dir', definitionPath: 'ok  dir/ANDW.md' }));
    expect(line(text, '- 名称')).not.toMatch(/[`<>]/);
    expect(dirOf(text)).toBe('ok  dir');
  });
  it('control characters and line separators in a path are escaped, never raw (single line, still exact)', () => {
    const odd = 'a\u2028b\u2029c';
    const text = buildSetupPrompt('update', target({ dirPath: odd, definitionPath: `${odd}/ANDW.md` }));
    expect(text).not.toContain('\u2028');
    expect(dirOf(text)).toBe(odd);
  });
  describe('end to end with real folders', () => {
    let tmp: string;
    beforeAll(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-r2-')); });
    afterAll(async () => { await fs.rm(tmp, { recursive: true, force: true }); });
    const project = (id: string) => `---\nandw_version: 1\ntype: project\nid: ${id}\nname: ${id}\ndocuments: []\n---\n`;
    it('Workspace Projects whose real folders differ only in spacing / backticks are copied with their own exact paths; Project ids are exact', async () => {
      const dirs = ['apps/client  portal', 'apps/client portal', 'apps/`odd`'];
      const root = await fs.realpath(await fs.mkdtemp(path.join(tmp, 'w-')));
      const reg: string[] = [];
      for (const [i, d] of dirs.entries()) {
        await fs.mkdir(path.join(root, d), { recursive: true });
        await fs.writeFile(path.join(root, d, 'ANDW.md'), project(`p${i}`));
        reg.push(`  - id: p${i}\n    path: ${JSON.stringify(d)}`);
      }
      await fs.writeFile(path.join(root, 'ANDW.md'), `---\nandw_version: 1\ntype: workspace\nname: W\nprojects:\n${reg.join('\n')}\n---\n`);
      const fresh = await loadRoot({ rootId: 'r', realRoot: root, definitionsOnly: true });
      for (const [i, d] of dirs.entries()) {
        const t = fresh.setupTargets.find((x) => x.targetId === `project:p${i}`)!;
        expect(t.dirPath).toBe(d);
        const r = await prepareSetupInstructions(root, 'r', t.targetId, { status: t.status, kind: t.kind, dirPath: t.dirPath, definitionPath: t.definitionPath, fingerprint: t.fingerprint });
        expect(r.ok, d).toBe(true);
        if (!r.ok) continue;
        expect(dirOf(r.text)).toBe(d);
        expect(defOf(r.text)).toBe(`${d}/ANDW.md`);
      }
      const ws = fresh.setupTargets.find((x) => x.targetId === 'root')!;
      const rw = await prepareSetupInstructions(root, 'r', 'root', { status: ws.status, kind: ws.kind, dirPath: ws.dirPath, definitionPath: ws.definitionPath, fingerprint: ws.fingerprint });
      expect(rw.ok && (rw.text.match(/"p[0-2]"/g) ?? []).sort()).toEqual(['"p0"', '"p1"', '"p2"']);
    });
    it('a path the Main contract refuses is never rewritten into another one: the copy is refused', async () => {
      const bad = { kind: 'project', name: 'P', dirPath: 'a/../b', definitionPath: 'a/../b/ANDW.md' } as const;
      // the Main-side builder is only reached after validation; the pure builder itself refuses anything that is not a safe relative path
      expect(() => buildSetupPrompt('new', bad)).toThrow();
      for (const dirPath of ['/abs/dir', 'C:/x', '\\\\srv\\x', 'a\\b', 'a/\nb', 'x'.repeat(2100)]) expect(() => buildSetupPrompt('new', { ...bad, dirPath, definitionPath: `${dirPath}/ANDW.md` }), dirPath.slice(0, 20)).toThrow();
    });
  });
});

describe('P2-B: "new" follows the ANDW.md v1 format of the type being created', () => {
  const fences = (text: string): string[] => [...text.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1]!);
  const workspaceText = buildSetupPrompt('new', { kind: 'workspace', name: 'W', dirPath: '', definitionPath: 'ANDW.md', projectIds: ['a'] });
  const projectText = buildSetupPrompt('new', { kind: 'project', name: 'P', dirPath: 'p', definitionPath: 'p/ANDW.md' });
  const quickText = buildSetupPrompt('new', { kind: 'quick', name: 'Q', dirPath: '', definitionPath: 'ANDW.md' });

  it('Workspace: never asks for documents (keys: andw_version / type / name / projects only), never creates child ANDW.md on its own', () => {
    for (const projectOnly of ['documentsに', 'documents に', 'documentsの各path', 'documents に適切なrole']) expect(workspaceText, projectOnly).not.toContain(projectOnly);
    expect(workspaceText).not.toMatch(/視覚文書は[^\n]*登録/);
    expect(workspaceText).toContain('documents を追加しない');
    expect(workspaceText).toMatch(/子ProjectのANDW\.md[^\n]*(作成しない|作らない)/);
    expect(workspaceText).toContain('projects');
  });
  it('Project: explains how to register visual documents in documents', () => {
    expect(projectText).toMatch(/documentsに[^\n]*登録/);
    expect(projectText).not.toMatch(/Workspace全体のANDW\.mdを作成(する|して)/);
  });
  it('Quick View: decides the type first, builds only a definition that fits it, and stops when the type is not certain', () => {
    expect(quickText).toMatch(/まず[^\n]*(単独Project|Workspace)[^\n]*判定/);
    expect(quickText).toContain('型が確定しない場合は');
    expect(quickText).toMatch(/確定したtypeに適合/);
    // the documents instruction exists only as part of the Project branch
    const idx = quickText.indexOf('documents');
    expect(idx).toBeGreaterThan(-1);
    expect(quickText).toMatch(/type: project の場合のみ[^\n]*documents/);
  });
  it('every mode builds ANDW.md once, exclusively, with its full content ready, and never tells the agent to overwrite it afterwards', () => {
    for (const text of [workspaceText, projectText, quickText]) {
      expect(text).toContain('内容を先に組み立て');
      expect(text).toContain('1回の排他的な作成');
      expect(text).not.toMatch(/(作成後|その後)[^\n]*(上書きする|上書きして|書き換える|書き換えて|追記する|追記して)/);
      expect(text).not.toMatch(/既存[^\n]*(上書きして|書き換えて)/);
    }
  });
  it('the format examples in the instructions are valid ANDW.md v1 for their type (parseAndwDefinition)', () => {
    const w = fences(workspaceText);
    const p = fences(projectText);
    expect(w).toHaveLength(1);
    expect(p).toHaveLength(1);
    const wr = parseAndwDefinition(w[0]!);
    const pr = parseAndwDefinition(p[0]!);
    expect(wr.status).toBe('valid');
    expect(pr.status).toBe('valid');
    expect(wr.status === 'valid' && wr.definition.type).toBe('workspace');
    expect(pr.status === 'valid' && pr.definition.type).toBe('project');
    expect(w[0]).not.toMatch(/^documents:/m);
    expect(Object.keys(Object.fromEntries(w[0]!.split('\n').filter((l) => /^[a-z_]+:/.test(l)).map((l) => [l.split(':')[0], 1])))).toEqual(['andw_version', 'type', 'name', 'projects']);
    expect(Object.keys(Object.fromEntries(p[0]!.split('\n').filter((l) => /^[a-z_]+:/.test(l)).map((l) => [l.split(':')[0], 1])))).toEqual(['andw_version', 'type', 'id', 'name', 'documents']);
    // Quick View carries both, because it has to choose
    expect(fences(quickText)).toHaveLength(2);
  });
  it('update / fix stay proposal-only and do not tell the agent to change an original', () => {
    for (const mode of ['update', 'fix'] as const) {
      const text = buildSetupPrompt(mode, { kind: 'workspace', name: 'W', dirPath: '', definitionPath: 'ANDW.md' });
      expect(text).toContain('自動更新しない');
      expect(text).toMatch(/上書き・削除・移動・改名しない/);
      expect(text).not.toContain('排他的な作成');
      expect(text).not.toMatch(/(README|ソース)[^\n]*(上書きして|書き換えて)/);
    }
  });
  it('visual documents: only new, unused paths inside the target; README and sources are never overwritten', () => {
    for (const text of [projectText, quickText]) {
      expect(text).toMatch(/未使用の新しいパス/);
      expect(text).toMatch(/既存のソースコード、既存のMarkdown、既存のANDW\.mdを、上書き/);
    }
  });
  it('an unregistered folder is never created or registered as a Project', () => {
    expect(workspaceText).toContain('未登録の子フォルダを、自動的にProjectとして登録・判断しない');
    expect(quickText).toContain('未登録');
  });
});
