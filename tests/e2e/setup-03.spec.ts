/**
 * (1) creating ANDW.md while other programs hold the folder open (a "pin failed" case seen in real use), (2) select all,
 * (3) role suggestions from file names. Real Electron, no physical input; temp folders only; folders hashed before / after.
 * Evidence: test-results/evidence/setup-03/*.png
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { promises as fs, watch } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'test-results/evidence/setup-03');
const WIN = process.platform === 'win32';
test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);

let app: ElectronApplication;
let page: Page;
let userData: string;
const temps: string[] = [];

/** 21 Markdown files, like a real project folder: some with clear names, some ambiguous. */
const FILES: Record<string, string> = {
  'README.md': '# Readme\n', 'REQUIREMENTS.md': '# Req\n', 'ARCHITECTURE.md': '# Arch\n', 'DESIGN.md': '# Design\n', 'SPECIFICATION.md': '# Spec\n',
  'WORKFLOW.md': '# Flow\n', 'API_SPEC.md': '# Api\n', 'TEST_PLAN.md': '# Test\n', 'DECISION.md': '# Dec\n', 'SECURITY.md': '# Sec\n', 'MANUAL.md': '# Man\n',
  'PLAN.md': '# Plan\n', 'AGENTS.md': '# Agents\n', 'DEVELOPMENT.md': '# Dev\n', 'MATRIX.md': '# Matrix\n', 'DIAGNOSTIC.md': '# Diag\n',
  'docs/要件定義.md': '# 要件\n', 'docs/テスト計画.md': '# テスト\n', 'docs/notes.md': '# Notes\n', 'docs/日本語 メモ.md': '# メモ\n', 'docs/adr/ADR-001.md': '# ADR\n',
};

async function mk(files: Record<string, string>): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup03-e2e-')));
  temps.push(root);
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text, 'utf8');
  }
  return root;
}
async function hashTree(root: string): Promise<string> {
  const out: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const e of (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { out.push('D ' + path.relative(root, p)); await walk(p); }
      else { const st = await fs.stat(p); out.push(`F ${path.relative(root, p)} ${st.size} ${st.mtimeMs} ${createHash('sha256').update(await fs.readFile(p)).digest('hex')}`); }
    }
  };
  await walk(root);
  return out.join('\n');
}
async function launch(folder: string, theme = 'codex-ice-dark'): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup03-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ appearance: { mode: 'fixed', fixed: theme }, motion: { mode: 'off' } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1280, height: 900 });
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, folder);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
async function quit(): Promise<void> {
  await app.close();
  await fs.rm(userData, { recursive: true, force: true });
}
const row = (id: string) => page.locator(`.setup-row[data-target="${id}"]`);
const wizard = () => page.locator('dialog.sw-dialog');
const shot = async (name: string) => { await fs.mkdir(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
const next = () => wizard().getByRole('button', { name: /次へ/ }).click();
const docRow = (p: string) => wizard().locator('.sw-doc', { has: page.locator(`.sw-doc-path:text-is("${p}")`) });
const selectAll = () => wizard().getByTestId('sw-select-all');

test.afterAll(async () => { for (const t of temps) { if (WIN) await fs.chmod(t, 0o777).catch(() => undefined); await fs.rm(t, { recursive: true, force: true }).catch(() => undefined); } });

test('21 Markdown files: select all / partial / clear, counts, indeterminate, edits are never reset; the result is valid with unique ids and exactly one new file', async () => {
  expect(Object.keys(FILES).length).toBe(21);
  const root = await mk(FILES);
  const before = await hashTree(root);
  await launch(root);
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await wizard().getByLabel(/Project ID/).fill('twenty-one');
  await wizard().getByRole('button', { name: /次へ/ }).click();
  await expect(wizard().locator('.sw-doc')).toHaveCount(21);
  await expect(selectAll()).not.toBeChecked();
  expect(await selectAll().evaluate((el: HTMLInputElement) => el.indeterminate)).toBe(false);
  await expect(wizard()).toContainText('登録: 0 件');
  await shot('01-step2-initial');
  // select all
  await selectAll().check();
  await expect(wizard().locator('.sw-doc input[type=checkbox]:checked')).toHaveCount(21);
  await expect(wizard()).toContainText('登録: 21 件');
  // one change: indeterminate; counts follow
  await docRow('DEVELOPMENT.md').getByRole('checkbox').uncheck();
  await expect(wizard()).toContainText('登録: 20 件');
  expect(await selectAll().evaluate((el: HTMLInputElement) => el.indeterminate)).toBe(true);
  // the user edits one role and one id; clearing / selecting everything must not reset them
  await docRow('AGENTS.md').getByRole('combobox').selectOption('plan');
  await docRow('AGENTS.md').getByLabel('文書ID').fill('agents-guide');
  await selectAll().click(); // from a partial selection the box selects everything (native indeterminate behavior) ...
  await expect(wizard()).toContainText('登録: 21 件');
  await selectAll().click(); // ... and the next click clears everything
  await expect(wizard().locator('.sw-doc input[type=checkbox]:checked')).toHaveCount(0);
  await expect(wizard()).toContainText('登録: 0 件');
  expect(await selectAll().evaluate((el: HTMLInputElement) => el.indeterminate)).toBe(false);
  await selectAll().check();
  await expect(docRow('AGENTS.md').getByRole('combobox')).toHaveValue('plan');
  await expect(docRow('AGENTS.md').getByLabel('文書ID')).toHaveValue('agents-guide');
  // keyboard: Space toggles the select-all box
  await selectAll().focus();
  await page.keyboard.press('Space');
  await expect(wizard()).toContainText('登録: 0 件');
  await page.keyboard.press('Space');
  await expect(wizard()).toContainText('登録: 21 件');
  await shot('02-step2-all-selected');
  await next();
  const text = await wizard().getByTestId('sw-text').innerText();
  expect((text.match(/^ {2}- id: /gm) ?? []).length).toBe(21);
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  await wizard().locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  const after = await hashTree(root);
  const added = after.split('\n').filter((l) => !before.split('\n').includes(l));
  expect(added.length, 'exactly one new file').toBe(1);
  expect(added[0]).toMatch(/^F ANDW\.md /);
  for (const l of before.split('\n')) expect(after.split('\n'), 'existing files unchanged').toContain(l);
  const written = await fs.readFile(path.join(root, 'ANDW.md'), 'utf8');
  const ids = [...written.matchAll(/^ {2}- id: (.+)$/gm)].map((m) => m[1]);
  expect(ids.length).toBe(21);
  expect(new Set(ids).size).toBe(21);
  await expect(row('root')).toHaveAttribute('data-status', 'configured');
  await expect(page.locator('.project-card').first()).toBeVisible();
  const state = await page.evaluate(() => [...document.querySelectorAll('.project-card .role-chip')].length);
  expect(state).toBeGreaterThan(0);
  await quit();
});

test('role suggestions: clear file names are proposed (and labelled), ambiguous ones are "other", the user\'s choice is never overwritten', async () => {
  const root = await mk(FILES);
  await launch(root);
  await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
  await next();
  await expect(wizard().getByTestId('sw-role-note')).toContainText('ファイル名だけ');
  await expect(wizard().getByTestId('sw-role-note')).toContainText('内容を読んだ結果ではありません');
  const expectRole: Record<string, string> = {
    'README.md': 'overview', 'REQUIREMENTS.md': 'requirements', 'ARCHITECTURE.md': 'architecture', 'DESIGN.md': 'design', 'SPECIFICATION.md': 'specification', 'WORKFLOW.md': 'workflow',
    'API_SPEC.md': 'api', 'TEST_PLAN.md': 'testing', 'DECISION.md': 'decision', 'SECURITY.md': 'security', 'MANUAL.md': 'manual', 'PLAN.md': 'plan',
    'docs/要件定義.md': 'requirements', 'docs/テスト計画.md': 'testing', 'docs/adr/ADR-001.md': 'decision',
    'AGENTS.md': 'other', 'DEVELOPMENT.md': 'other', 'MATRIX.md': 'other', 'DIAGNOSTIC.md': 'other', 'docs/notes.md': 'other', 'docs/日本語 メモ.md': 'other',
  };
  for (const [p, role] of Object.entries(expectRole)) {
    await docRow(p).getByRole('checkbox').check();
    await expect(docRow(p).getByRole('combobox'), p).toHaveValue(role);
    if (role !== 'other') await expect(docRow(p).getByTestId('sw-suggested'), p).toContainText('ファイル名からの候補');
    else await expect(docRow(p).getByTestId('sw-suggested'), p).toHaveCount(0);
  }
  await shot('03-step2-role-suggestions');
  // the user overrides; the label goes away and neither checking / unchecking / going back and forth resets it
  await docRow('README.md').getByRole('combobox').selectOption('manual');
  await expect(docRow('README.md').getByTestId('sw-suggested')).toHaveCount(0);
  await docRow('README.md').getByRole('checkbox').uncheck();
  await docRow('README.md').getByRole('checkbox').check();
  await expect(docRow('README.md').getByRole('combobox')).toHaveValue('manual');
  await wizard().getByRole('button', { name: /戻る/ }).click();
  await next();
  await expect(docRow('README.md').getByRole('combobox')).toHaveValue('manual');
  await next();
  const text = await wizard().getByTestId('sw-text').innerText();
  expect(text).toMatch(/id: readme\s+role: manual\s+path: README\.md/);
  expect(text).toMatch(/role: api\s+path: API_SPEC\.md/);
  await quit();
});

test.describe('creating while other programs hold the folder open (a pin-failed case seen in real use)', () => {
  test.skip(!WIN, 'Windows-only behavior (ubuntu does not create at all)');

  test('the app\'s own folder watcher + an Explorer/editor-like handle + a recursive watcher of another program + a reader on a document: ANDW.md is created', async () => {
    const root = await mk(FILES);
    const before = await hashTree(root);
    await launch(root); // the app watches the folder
    const shared = await fs.open(root, 'r');
    const other = watch(root, { recursive: true, persistent: false }, () => undefined);
    const reader = await fs.open(path.join(root, 'README.md'), 'r');
    try {
      await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
      await wizard().getByLabel(/Project ID/).fill('shared-use');
      await next(); await next();
      await expect(wizard().getByTestId('sw-text')).toBeVisible();
      await wizard().getByTestId('sw-create').click();
      await expect(wizard().getByTestId('sw-done')).toBeVisible();
      await shot('04-created-while-folder-in-use');
    } finally {
      await reader.close(); other.close(); await shared.close();
    }
    const after = await hashTree(root);
    expect(after.split('\n').filter((l) => !before.split('\n').includes(l)).length).toBe(1);
    await expect(row('root')).toHaveAttribute('data-status', 'configured');
    // the app's watcher still works after the creation (it was suspended only if the folder itself had to be pinned): an external new file is noticed
    await wizard().locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
    const count = () => page.locator('.stat', { hasText: 'Markdown' }).locator('dd');
    const n0 = Number(((await count().innerText()) || '0').replace(/,/g, ''));
    await fs.writeFile(path.join(root, 'late.md'), '# Late\n', 'utf8');
    await expect.poll(async () => Number(((await count().innerText()) || '0').replace(/,/g, '')), { timeout: 20_000 }).toBe(n0 + 1);
    await quit();
  });

  test('every entry inside the folder is held exclusively by another program: refused with an honest, specific message and nothing written; creating works after release', async () => {
    const root = await mk({ 'README.md': '# R\n' });
    const before = await hashTree(root);
    await launch(root);
    const held = await fs.open(path.join(root, 'README.md'), 0 | 0x10000000);
    await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
    await next(); await next();
    await expect(wizard().getByTestId('sw-text')).toBeVisible();
    await wizard().getByTestId('sw-create').click();
    await expect(wizard().locator('[role=alert]').first()).toContainText('他のプログラムが使用中');
    await expect(wizard().getByTestId('sw-created-state')).toContainText('ANDW.mdは作られていません');
    await expect(page.locator('.toast', { hasText: '作成しました' })).toHaveCount(0);
    await shot('05-pin-failed-specific-message');
    await held.close();
    expect(await hashTree(root)).toBe(before);
    await wizard().getByRole('button', { name: 'もう一度確認する' }).click();
    await wizard().getByTestId('sw-create').click();
    await expect(wizard().getByTestId('sw-done')).toBeVisible();
    await quit();
  });
});

for (const [theme, label] of [['codex-ice-dark', 'dark'], ['codex-ice-light', 'light'], ['blueprint-dark', 'blueprint'], ['newsprint-light', 'paper']] as const) {
  test(`document step with select-all and role labels: ${label}, narrow widths, keyboard`, async () => {
    const root = await mk(FILES);
    await launch(root, theme);
    await row('root').getByRole('button', { name: 'ANDWで初期設定' }).click();
    await next();
    await selectAll().check();
    for (const [w, h, tag] of [[1280, 900, 'wide'], [820, 760, 'medium'], [560, 720, 'narrow']] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(150);
      const m = await page.evaluate(() => {
        const d = document.querySelector('dialog.sw-dialog') as HTMLElement;
        const r = d.getBoundingClientRect();
        return { overflowX: document.documentElement.scrollWidth > window.innerWidth, dialogFits: r.left >= -1 && r.right <= window.innerWidth + 1, innerOverflow: d.scrollWidth > d.clientWidth + 1, footVisible: (document.querySelector('.sw-foot') as HTMLElement).getBoundingClientRect().bottom <= window.innerHeight + 1 };
      });
      expect(m, `${label} ${tag}`).toEqual({ overflowX: false, dialogFits: true, innerOverflow: false, footVisible: true });
      await shot(`theme-${label}-${tag}-step2`);
    }
    await page.keyboard.press('Escape');
    await expect(wizard()).toHaveCount(0);
    await quit();
  });
}
