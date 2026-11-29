/**
 * Registering a Markdown that no ANDW.md entry covers, from the note on the document itself. Real Electron, no physical input
 * (Playwright drives the page over CDP). Fixtures live in temp folders ONLY (never a user's project); every folder is hashed (content, size, mtime,
 * SHA-256) before and after. Evidence: test-results/evidence/setup-04/*.png
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'test-results/evidence/setup-04');
const WIN = process.platform === 'win32';
test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);
test.skip(!WIN, 'in-app ANDW.md creation / editing is Windows-only (ADR-047/049)');

const project = (id: string, extra = '') => `---\nandw_version: 1\ntype: project\nid: ${id}\nname: ${id}\n# keep this comment\ndocuments:\n  - id: readme\n    role: overview\n    path: README.md   # the readme\n${extra}---\n\n# ${id}\n\nbody 日本語\n`;
const workspace = (projects: { id: string; path: string }[]) => `---\nandw_version: 1\ntype: workspace\nname: WS\nprojects:\n${projects.map((p) => `  - id: ${p.id}\n    path: ${p.path}`).join('\n')}\n---\n\n# WS\n`;
const longDoc = (title: string) => `# ${title}\n\n${Array.from({ length: 80 }, (_, i) => `段落 ${i + 1} の本文です。`).join('\n\n')}\n\n## 末尾の見出し\n\nおわり\n`;

let app: ElectronApplication;
let page: Page;
let userData: string;
const temps: string[] = [];

async function mk(files: Record<string, string>): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup04-e2e-')));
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
const sha = async (p: string) => createHash('sha256').update(await fs.readFile(p)).digest('hex');

async function launch(folder: string): Promise<void> {
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-setup04-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ appearance: { mode: 'fixed', fixed: 'codex-ice-dark' }, motion: { mode: 'off' } }), 'utf8');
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
const wizard = () => page.locator('dialog.sw-dialog');
const shot = async (name: string) => { await fs.mkdir(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.png') }); };
const next = () => wizard().getByRole('button', { name: /次へ/ }).click();
const note = () => page.getByTestId('doc-register');

/** Opens a Markdown through the folder tree (the way a document that is not registered is reached). */
async function openViaTree(rel: string, folderTab = true): Promise<void> {
  if (folderTab) await page.getByRole('tab', { name: 'フォルダ' }).click().catch(() => undefined); // Quick View has no tab strip
  const parts = rel.split('/');
  const file = page.locator('.tree-row.is-file', { hasText: parts[parts.length - 1]! }).first();
  const dirs = parts.slice(0, -1);
  for (const [i, dir] of dirs.entries()) {
    const child = i + 1 < dirs.length ? page.locator('.tree-row.is-dir', { hasText: dirs[i + 1]! }).first() : file;
    if (await child.isVisible().catch(() => false)) continue; // this folder is already open
    await page.locator('.tree-row.is-dir', { hasText: dir }).first().click();
  }
  await file.click();
  await expect(page.locator('[data-andw-document]')).toBeVisible();
}
test.afterAll(async () => { for (const t of temps) await fs.rm(t, { recursive: true, force: true }).catch(() => undefined); });

test('Quick View without ANDW.md: the note is a button; the SAME wizard creates ANDW.md with this document already selected; tags work afterwards', async () => {
  const root = await mk({ 'README.md': '# Readme\n', '資料/unk.md': longDoc('未登録メモ') });
  const before = await hashTree(root);
  await launch(root);
  await openViaTree('資料/unk.md', false);
  await expect(note()).toBeVisible();
  await expect(note()).toHaveAttribute('data-mode', 'create');
  await expect(note()).toContainText('ANDW.mdがない');
  expect(await note().evaluate((el) => el.tagName)).toBe('BUTTON');
  await note().focus();
  await expect(note()).toBeFocused();
  await shot('01-quick-note');
  await page.keyboard.press('Enter'); // keyboard operable
  await expect(wizard()).toBeVisible();
  await expect(wizard().locator('#sw-title')).toContainText('ANDWで初期設定');
  expect(await hashTree(root)).toBe(before); // opening the wizard writes nothing
  await next(); // ① → ②
  // the document the note belongs to is the (only) pre-selected candidate
  await expect(wizard().locator('.sw-doc input[type=checkbox]:checked')).toHaveCount(1);
  await expect(wizard().locator('.sw-doc.is-checked .sw-doc-path')).toHaveText('資料/unk.md');
  await expect(wizard().locator('.sw-doc', { hasText: 'README.md' }).getByRole('checkbox')).not.toBeChecked();
  await shot('02-quick-step2');
  await next();
  await expect(wizard().getByTestId('sw-text')).toContainText('path: "資料/unk.md"');
  expect(await hashTree(root)).toBe(before); // preview: still nothing written
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  await wizard().locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  expect(await fs.readdir(root)).toContain('ANDW.md');
  expect(await fs.readFile(path.join(root, '資料/unk.md'), 'utf8')).toBe(longDoc('未登録メモ'));
  // the note is gone; the real tag editor is there and works
  await expect(note()).toHaveCount(0);
  await expect(page.locator('.doc-tags')).toBeVisible();
  await page.locator('.doc-tags').getByRole('button', { name: 'タグを追加' }).click();
  await page.locator('.doc-tags input[aria-label="タグを追加"]').fill('レビュー待ち');
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-tags')).toContainText('レビュー待ち');
  await shot('03-quick-after-tags');
  await quit();
});

test('Existing Project ANDW.md: the note names the real state, opens the add mode, shows the exact diff; confirm adds ONE entry, keeps everything else; tags and categories work; the scroll position stays', async () => {
  const root = await mk({ 'ANDW.md': project('demo'), 'README.md': '# Readme\n', '資料/unk.md': longDoc('未登録メモ'), '資料/other.md': '# 別の文書\n' });
  const originalAndw = await fs.readFile(path.join(root, 'ANDW.md'), 'utf8');
  const before = await hashTree(root);
  await launch(root);
  await openViaTree('資料/unk.md');
  await expect(note()).toHaveAttribute('data-mode', 'add');
  await expect(note()).toContainText('ANDW.md');
  await expect(note()).toContainText('未登録');
  await expect(page.locator('.doc-tags-note')).not.toContainText('ANDW.mdなし'); // never "no ANDW.md" when there is one
  await shot('04-add-note');
  // scroll down first: the position must survive the registration
  await page.locator('#main-content').evaluate((el) => el.scrollTo({ top: 900 }));
  const scrolled = await page.locator('#main-content').evaluate((el) => el.scrollTop);
  expect(scrolled).toBeGreaterThan(300);
  await page.evaluate(() => (document.querySelector('[data-testid="doc-register"]') as HTMLElement).click());
  await expect(wizard()).toBeVisible();
  await expect(wizard().locator('#sw-title')).toContainText('ANDW.mdに文書を追加');
  await expect(wizard().getByTestId('sw-add-facts')).toContainText('登録済みの文書（1件）はそのまま');
  expect(await hashTree(root)).toBe(before);
  await shot('05-add-step1');
  await next();
  // only the unregistered documents are candidates (README.md is registered: not offered); the one we came from is selected
  await expect(wizard().locator('.sw-doc-path')).toHaveText(['資料/other.md', '資料/unk.md']);
  await expect(wizard().locator('.sw-doc.is-checked .sw-doc-path')).toHaveText('資料/unk.md');
  // the user decides id and role (the file-name proposal is only a candidate)
  const rowEl = wizard().locator('.sw-doc', { hasText: '資料/unk.md' });
  await rowEl.getByLabel('文書ID').fill('unknown-memo');
  await rowEl.getByRole('combobox').selectOption('plan');
  await expect(wizard().getByRole('button', { name: /次へ/ })).toBeEnabled();
  await rowEl.getByLabel('文書ID').fill('readme'); // an id that is already registered is refused
  await expect(wizard().getByRole('button', { name: /次へ/ })).toBeDisabled();
  await expect(rowEl).toContainText('既に');
  await rowEl.getByLabel('文書ID').fill('unknown-memo');
  await shot('06-add-step2');
  await next();
  const diff = await wizard().getByTestId('sw-diff').innerText();
  expect(diff).toContain('+   - id: unknown-memo');
  expect(diff).toContain('+     role: plan');
  expect(diff).toContain('+     path: "資料/unk.md"');
  await expect(wizard().getByTestId('sw-abs')).toHaveText(path.join(root, 'ANDW.md'));
  await expect(wizard().getByTestId('sw-orig-sha')).toHaveAttribute('title', createHash('sha256').update(originalAndw).digest('hex'));
  const full = await wizard().getByTestId('sw-text').innerText();
  expect(full).toContain('# keep this comment');
  expect(full).toContain('path: README.md   # the readme');
  expect(await hashTree(root)).toBe(before); // the preview wrote NOTHING (bytes, size, mtime of every file identical)
  await shot('07-add-preview');
  // double click: exactly one write
  await wizard().getByTestId('sw-create').dblclick();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  await expect(wizard().getByTestId('sw-backup-done')).toBeVisible();
  const after = await fs.readFile(path.join(root, 'ANDW.md'), 'utf8');
  expect(after.replace('\n  - id: unknown-memo\n    role: plan\n    path: "資料/unk.md"', '')).toBe(originalAndw); // insert-only
  expect((after.match(/id: unknown-memo/g) ?? []).length).toBe(1);
  // the backup of the original lives in the app's own data folder, with the original bytes
  const backupRoot = path.join(userData, 'setup-backups');
  const files: string[] = [];
  const walk = async (d: string): Promise<void> => { for (const e of await fs.readdir(d, { withFileTypes: true })) { const q = path.join(d, e.name); if (e.isDirectory()) await walk(q); else files.push(q); } };
  await walk(backupRoot);
  const bak = files.filter((f) => f.endsWith('.bak'));
  expect(bak).toHaveLength(1);
  expect(await fs.readFile(bak[0]!, 'utf8')).toBe(originalAndw);
  expect((await fs.readdir(root)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  expect(await fs.readFile(path.join(root, '資料/unk.md'), 'utf8')).toBe(longDoc('未登録メモ')); // the Markdown itself is untouched
  expect(await fs.readFile(path.join(root, 'README.md'), 'utf8')).toBe('# Readme\n');
  await shot('08-add-done');
  await wizard().locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  await expect(wizard()).toHaveCount(0);
  // note gone, same document still selected with its scroll position, tags + categories editable through the existing UI
  await expect(note()).toHaveCount(0);
  await expect(page.locator('[data-andw-document] h1').first()).toHaveText('未登録メモ');
  expect(Math.abs((await page.locator('#main-content').evaluate((el) => el.scrollTop)) - scrolled)).toBeLessThan(40);
  await expect(page.locator('.doc-meta .role-chip')).toContainText('計画');
  await page.locator('.doc-tags').getByRole('button', { name: 'タグを追加' }).click();
  await page.locator('.doc-tags input[aria-label="タグを追加"]').fill('v2');
  await page.keyboard.press('Enter');
  await expect(page.locator('.doc-tags')).toContainText('v2');
  await shot('09-add-after-tags');
  await quit();
});

test('Workspace: the document is added to the ONE Project that contains it; the Workspace ANDW.md and the other Project stay byte-identical; a loose file is refused with a reason', async () => {
  const root = await mk({
    'ANDW.md': workspace([{ id: 'a', path: 'proj-a' }, { id: 'b', path: 'proj-b' }]),
    'proj-a/ANDW.md': project('a'), 'proj-a/README.md': '# A\n', 'proj-a/docs/new.md': '# 追加する文書\n\n本文\n',
    'proj-b/ANDW.md': project('b'), 'proj-b/README.md': '# B\n',
    'loose.md': '# ルート直下の文書\n',
  });
  const wsHash = await sha(path.join(root, 'ANDW.md'));
  const bHash = await hashTree(path.join(root, 'proj-b'));
  await launch(root);
  // a loose file at the Workspace root: no guessing, a reason, no button
  await page.getByRole('tab', { name: 'フォルダ' }).click();
  await page.locator('.tree-row.is-file', { hasText: 'loose.md' }).first().click();
  await expect(page.getByTestId('doc-register-none')).toBeVisible();
  await expect(page.getByTestId('doc-register-none')).toContainText('Workspaceには文書を登録しないため');
  await expect(note()).toHaveCount(0);
  await shot('10-workspace-loose');
  // a file inside proj-a
  await openViaTree('proj-a/docs/new.md', false);
  await expect(note()).toHaveAttribute('data-mode', 'add');
  await expect(note()).toContainText('Project「a」');
  await note().click();
  await next();
  await expect(wizard().locator('.sw-doc-path')).toHaveText(['docs/new.md']); // relative to the Project folder; proj-b's / the root's files are not offered
  await next();
  await expect(wizard().getByTestId('sw-abs')).toHaveText(path.join(root, 'proj-a', 'ANDW.md'));
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  await wizard().locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  expect(await sha(path.join(root, 'ANDW.md'))).toBe(wsHash);
  expect(await hashTree(path.join(root, 'proj-b'))).toBe(bHash);
  expect(await fs.readFile(path.join(root, 'proj-a/ANDW.md'), 'utf8')).toContain('path: docs/new.md');
  await expect(note()).toHaveCount(0);
  await expect(page.locator('.doc-tags')).toBeVisible();
  await shot('11-workspace-done');
  await quit();
});

test('Safe refusals in the real app: the original changed after the preview (nothing replaced); an ANDW.md layout that cannot be edited safely (reason, nothing rewritten); invalid definition (no button)', async () => {
  // (a) original changed after the preview
  const root = await mk({ 'ANDW.md': project('demo'), 'README.md': '# Readme\n', 'unk.md': '# 未登録\n' });
  await launch(root);
  await openViaTree('unk.md');
  await note().click();
  await next();
  await next();
  await expect(wizard().getByTestId('sw-text')).toBeVisible();
  const theirs = `${project('demo')}\n<!-- edited by someone else after the preview -->\n`;
  await fs.writeFile(path.join(root, 'ANDW.md'), theirs, 'utf8');
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().locator('[role=alert]').first()).toBeVisible();
  await expect(wizard().getByTestId('sw-created-state')).toContainText('変更されていません');
  expect(await fs.readFile(path.join(root, 'ANDW.md'), 'utf8')).toBe(theirs); // the other writer's content survives
  expect((await fs.readdir(root)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  await shot('12-refused-changed');
  await wizard().getByRole('button', { name: 'キャンセル' }).click();
  await quit();

  // (b) a flow-style documents list: refused with a reason, never rewritten
  const flow = '---\nandw_version: 1\ntype: project\nid: demo\nname: demo\ndocuments: [{id: readme, role: overview, path: README.md}]\n---\n\n# demo\n';
  const root2 = await mk({ 'ANDW.md': flow, 'README.md': '# Readme\n', 'unk.md': '# 未登録\n' });
  const before2 = await hashTree(root2);
  await launch(root2);
  await openViaTree('unk.md');
  await note().click();
  await next();
  await next();
  await expect(wizard().locator('[role=alert]')).toContainText('手動');
  await expect(wizard().getByTestId('sw-create')).toHaveCount(0);
  expect(await hashTree(root2)).toBe(before2);
  await shot('13-refused-format');
  await wizard().getByRole('button', { name: 'キャンセル' }).click();
  await quit();

  // (c) an ANDW.md that cannot be read as a definition: the note explains, no button
  const root3 = await mk({ 'ANDW.md': 'not a valid definition', 'unk.md': '# 未登録\n' });
  const before3 = await hashTree(root3);
  await launch(root3);
  await openViaTree('unk.md', false);
  await expect(note()).toHaveCount(0);
  await expect(page.getByTestId('doc-register-none')).toContainText('安全に解釈できない');
  expect(await hashTree(root3)).toBe(before3);
  await quit();
});

test('Cancel and close leave every byte unchanged; reopening the wizard starts fresh', async () => {
  const root = await mk({ 'ANDW.md': project('demo'), 'README.md': '# Readme\n', 'unk.md': '# 未登録\n' });
  const before = await hashTree(root);
  await launch(root);
  await openViaTree('unk.md');
  await note().click();
  await next();
  await next();
  await expect(wizard().getByTestId('sw-text')).toBeVisible();
  await wizard().getByRole('button', { name: 'キャンセル' }).click();
  await expect(wizard()).toHaveCount(0);
  expect(await hashTree(root)).toBe(before);
  await expect(note()).toBeVisible();
  await note().click();
  await expect(wizard().locator('#sw-h1')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(wizard()).toHaveCount(0);
  expect(await hashTree(root)).toBe(before);
  await quit();
});

/** 520 Markdown files: more than the wizard's 500-candidate cap. The one that is clicked sorts LAST (beyond the cap). */
const many = (n: number): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`d${String(i).padStart(3, '0')}.md`, `# 文書 ${i}\n`]));

test('more than 500 Markdown files, ANDW.md absent: the clicked document beyond the cap is still in the wizard and pre-selected; the cap stays 500', async () => {
  const root = await mk({ ...many(520), 'zzz-last.md': '# 末尾の文書\n\n本文\n' });
  await launch(root);
  await openViaTree('zzz-last.md', false);
  await expect(note()).toHaveAttribute('data-mode', 'create');
  await note().click();
  await next();
  await expect(wizard().locator('.sw-doc')).toHaveCount(500); // the cap is not raised
  await expect(wizard().locator('.sw-doc input[type=checkbox]:checked')).toHaveCount(1);
  await expect(wizard().locator('.sw-doc.is-checked .sw-doc-path')).toHaveText('zzz-last.md');
  await next();
  await expect(wizard().getByTestId('sw-text')).toContainText('path: zzz-last.md');
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  const text = await fs.readFile(path.join(root, 'ANDW.md'), 'utf8');
  expect(text).toContain('path: zzz-last.md');
  expect((text.match(/path: /g) ?? []).length).toBe(1);
  await quit();
});

test('more than 500 unregistered Markdown files in an existing Project: the clicked document beyond the cap is pre-selected and added', async () => {
  const root = await mk({ 'ANDW.md': project('demo'), 'README.md': '# Readme\n', ...many(520), 'zzz-last.md': '# 末尾の文書\n\n本文\n' });
  await launch(root);
  await openViaTree('zzz-last.md');
  await expect(note()).toHaveAttribute('data-mode', 'add');
  await note().click();
  await next();
  await expect(wizard().locator('.sw-doc')).toHaveCount(500);
  await expect(wizard().locator('.sw-doc input[type=checkbox]:checked')).toHaveCount(1);
  await expect(wizard().locator('.sw-doc.is-checked .sw-doc-path')).toHaveText('zzz-last.md');
  await next();
  await expect(wizard().getByTestId('sw-diff')).toContainText('path: zzz-last.md');
  await wizard().getByTestId('sw-create').click();
  await expect(wizard().getByTestId('sw-done')).toBeVisible();
  const text = await fs.readFile(path.join(root, 'ANDW.md'), 'utf8');
  expect(text).toContain('path: zzz-last.md');
  expect((text.match(/path: /g) ?? []).length).toBe(2); // README.md + the one document
  await wizard().locator('.sw-foot').getByRole('button', { name: '閉じる' }).click();
  await expect(note()).toHaveCount(0);
  await expect(page.locator('.doc-tags')).toBeVisible();
  await quit();
});

test('Workspace with a nested Project that needs review: a file inside it is NOT offered to the parent Project (reason shown, nothing written)', async () => {
  const root = await mk({
    'ANDW.md': workspace([{ id: 'a', path: 'proj-a' }, { id: 'inner', path: 'proj-a/inner' }]),
    'proj-a/ANDW.md': project('a'), 'proj-a/README.md': '# A\n', 'proj-a/inner/ANDW.md': 'not a definition', 'proj-a/inner/x.md': '# x\n',
  });
  const before = await hashTree(root);
  await launch(root);
  await openViaTree('proj-a/inner/x.md');
  await expect(note()).toHaveCount(0);
  await expect(page.getByTestId('doc-register-none')).toContainText('一つに決められません');
  expect(await hashTree(root)).toBe(before);
  await quit();
});
