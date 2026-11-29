/**
 * V-04: role-specific index in the right panel, in the real Electron app against a real temp folder.
 * The folder is also edited from the outside to prove the automatic reload refreshes the index.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let app: ElectronApplication;
let page: Page;
let work: string;
let out: string;
let userData: string;
const nav = (t: string) => page.locator('.nav-item', { hasText: t }).first();
const article = () => page.locator('article.doc-sheet:not(.is-leaving)');
const panel = () => page.locator('[data-testid="spec-index"]');

const filler = (n: number) => Array.from({ length: n }, (_, i) => `段落${i + 1}。これは長文確認用の本文で、スクロールが必要になるように十分な長さの日本語を並べています。`).join('\n\n');

const FILES: Record<string, string> = {
  'ANDW.md': `---
andw_version: 1
type: project
id: v04
name: V04検証
documents:
  - { id: req, role: requirements, path: docs/req.md }
  - { id: arch, role: architecture, path: docs/arch.md }
  - { id: api, role: api, path: docs/api.md }
  - { id: test, role: testing, path: docs/test.md }
  - { id: plain, role: manual, path: docs/plain.md }
  - { id: noid, role: requirements, path: docs/noid.md }
  - { id: nohttp, role: specification, path: docs/nohttp.md }
---
# V04検証
`,
  'docs/req.md': `# 要件定義書

## 機能要件

### REQ-001 ログインできる
重要度: 高

受入条件: 正しい資格情報でホームへ遷移する

${filler(12)}

### REQ-002 履歴を見られる
優先度: 中

${filler(12)}

### REQ-001 重複した見出し

${filler(6)}

## 一覧

| 要件ID | 要件 | 優先度 | 受入条件 |
|---|---|---|---|
| FR-10 | 検索 | Must | 1秒以内に結果 |
| FR-11 | 出力 | Should | - |

${filler(10)}
`,
  'docs/arch.md': `# アーキテクチャ

## 全体構成

\`\`\`mermaid
flowchart LR
  A[クライアント] --> B[サーバー]
\`\`\`

${filler(10)}

## データ設計

\`\`\`mermaid
sequenceDiagram
  A->>B: 取得
\`\`\`

${filler(6)}

## コンポーネント

### 認証サービス
### 通知サービス
`,
  'docs/api.md': `# API仕様

## GET /users
一覧を返す。

${filler(10)}

## POST /users
作成する。

${filler(10)}

## DELETE /users/{id}
削除する。
`,
  'docs/test.md': `# テスト仕様

## 認証

### TC-001 ログイン成功
結果: PASS

### TC-002 ロック
Result: FAIL

### TC-003 リセット
`,
  'docs/plain.md': '# 手順書\n\n## 概要\n\nREQ-001 と GET /users は文中の言及です。\n',
  'docs/noid.md': '# ID無し要件\n\n## 背景\n\nIDの無い自由記述の要件です。\n',
  'docs/nohttp.md': '# 仕様\n\nHTTPの話はしていません。\n\n| 項目 | 値 |\n|---|---|\n| 速度 | 1 |\n',
};

async function hashTree(dir: string): Promise<Record<string, string>> {
  const res: Record<string, string> = {};
  const walk = async (d: string) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else res[path.relative(dir, p)] = createHash('sha256').update(await fs.readFile(p)).digest('hex');
    }
  };
  await walk(dir);
  return res;
}
async function openFolder(dir: string): Promise<void> {
  await app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [t] })) as typeof dialog.showOpenDialog; }, dir);
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.sidebar');
}
const inView = (sel: string) => page.locator(sel).first().evaluate((el) => {
  const c = document.querySelector('.canvas')!.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return r.top >= c.top - 2 && r.top < c.bottom - 40;
});

test.beforeAll(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-v04-src-'));
  out = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-v04-out-'));
  for (const [rel, text] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(work, rel)), { recursive: true });
    await fs.writeFile(path.join(work, rel), text, 'utf8');
  }
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-v04-ud-'));
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ motion: { mode: 'on', intensity: 'rich', deckPreview: false } }), 'utf8');
  app = await electron.launch({ args: [ROOT], cwd: ROOT, env: { ...process.env, ANDW_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0' } });
  page = await app.firstWindow();
  await page.waitForSelector('.app');
  await page.setViewportSize({ width: 1400, height: 860 });
  await openFolder(work);
});
test.afterAll(async () => {
  await app?.close();
  await Promise.all([work, out, userData].map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

test('requirements: IDs with explicit priority / acceptance, collisions shown, jump lands on the heading and on the table row', async () => {
  const before = await hashTree(work);
  await nav('要件定義書').click();
  await expect(article().locator('h1').first()).toBeVisible();
  await expect(panel()).toHaveAttribute('data-kind', 'requirements');
  await expect(page.getByTestId('spec-count')).toContainText('5');
  await expect(page.getByTestId('spec-count')).toContainText('重複ID 1 件: REQ-001');
  const items = page.getByTestId('spec-items').locator('.spec-item');
  await expect(items).toHaveCount(5);
  await expect(items.nth(0)).toContainText('重要度 高');
  await expect(items.nth(0)).toContainText('正しい資格情報でホームへ遷移する');
  await expect(items.nth(0)).toContainText('重複 ×2');
  await expect(items.nth(1)).toContainText('重要度 中') // written as 優先度 in the document;
  await expect(items.nth(4)).toContainText('FR-11');
  await expect(items.nth(4)).not.toContainText('受入条件'); // "-" is not an acceptance condition
  // jump to a heading-based requirement far below the fold
  await page.locator('.canvas').evaluate((el) => { el.scrollTop = 0; });
  await items.nth(1).locator('a').click();
  await expect.poll(() => inView('#req-002-履歴を見られる')).toBe(true);
  // jump to a table row (the row, not only its section heading)
  await page.locator('.canvas').evaluate((el) => { el.scrollTop = 0; });
  await items.nth(4).locator('a').click();
  await expect.poll(() => page.locator('tr:has-text("FR-11")').first().evaluate((el) => {
    const c = document.querySelector('.canvas')!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return r.top >= c.top - 2 && r.bottom <= c.bottom;
  })).toBe(true);
  expect(await hashTree(work)).toEqual(before); // read-only
});

test('architecture: diagram navigation (type + section) jumps to the diagram; components listed', async () => {
  await nav('アーキテクチャ').click();
  await expect(article().locator('h1').first()).toBeVisible();
  await expect(panel()).toHaveAttribute('data-kind', 'design');
  const diagrams = page.getByTestId('spec-diagrams').locator('.spec-item');
  await expect(diagrams).toHaveCount(2);
  await expect(diagrams.nth(0)).toContainText('フローチャート');
  await expect(diagrams.nth(1)).toContainText('シーケンス図');
  await expect(diagrams.nth(1)).toContainText('データ設計');
  await expect(page.getByTestId('spec-components').locator('.spec-item')).toHaveText(['認証サービス', '通知サービス']);
  await page.locator('.canvas').evaluate((el) => { el.scrollTop = 0; });
  await diagrams.nth(1).locator('a').click();
  await expect.poll(() => page.locator('.md-mermaid').nth(1).evaluate((el) => {
    const c = document.querySelector('.canvas')!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return r.top >= c.top - 2 && r.top < c.bottom - 40;
  })).toBe(true);
  // the existing diagram rendering / zoom tools are untouched
  await expect(page.locator('.md-mermaid').first()).toBeVisible();
});

test('api: explicit endpoints with distinguishable methods; jump to the section; no-HTTP spec falls back to the generic view', async () => {
  await nav('API仕様').click();
  await expect(article().locator('h1').first()).toBeVisible();
  await expect(panel()).toHaveAttribute('data-kind', 'api');
  await expect(page.getByTestId('spec-count')).toContainText('3');
  const items = page.getByTestId('spec-items').locator('.spec-item');
  await expect(items.nth(0).locator('.spec-method')).toHaveText('GET');
  await expect(items.nth(1).locator('.spec-method')).toHaveText('POST');
  await expect(items.nth(2).locator('.spec-method')).toHaveText('DELETE');
  const colors = await items.locator('.spec-method').evaluateAll((els) => els.map((e) => getComputedStyle(e).color));
  expect(new Set(colors).size).toBe(3);
  await page.locator('.canvas').evaluate((el) => { el.scrollTop = 0; });
  await items.nth(2).locator('a').click();
  await expect.poll(() => inView('#delete-usersid')).toBe(true);
  // a specification without any HTTP notation
  await nav('仕様').first().click();
  await expect(article().locator('h1').first()).toContainText('仕様');
  await expect(panel()).toHaveAttribute('data-empty', 'true');
  await expect(panel()).toContainText('通常の仕様書として表示');
  await expect(article().locator('table')).toBeVisible(); // the body is the normal generic view
});

test('testing: only explicitly written results are shown', async () => {
  await nav('テスト仕様').click();
  await expect(article().locator('h1').first()).toBeVisible();
  await expect(panel()).toHaveAttribute('data-kind', 'testing');
  const items = page.getByTestId('spec-items').locator('.spec-item');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0).locator('.spec-chip.is-result-pass')).toHaveText('PASS');
  await expect(items.nth(1).locator('.spec-chip.is-result-fail')).toHaveText('FAIL');
  await expect(items.nth(2).locator('.spec-chip')).toHaveCount(0); // no result written → nothing shown
  await expect(page.getByTestId('spec-results')).toContainText('PASS系 1');
  await expect(page.getByTestId('spec-results')).toContainText('記載なし 1');
});

test('role switching: the index follows the document; roles without a dedicated view and ID-less documents stay generic', async () => {
  await nav('要件定義書').click();
  await expect(panel()).toHaveAttribute('data-kind', 'requirements');
  await nav('手順書').click();
  await expect(article().locator('h1').first()).toContainText('手順書');
  await expect(panel()).toHaveCount(0); // manual: the generic view, no extra section at all
  await expect(page.locator('.outline .toc')).toBeVisible(); // the normal table of contents remains
  await nav('ID無し要件').click();
  await expect(panel()).toHaveAttribute('data-empty', 'true');
  await expect(panel()).toContainText('要件IDの記載が見つかりません');
  await expect(article()).toContainText('IDの無い自由記述の要件です。');
});

test('auto-update: an external edit refreshes the index (and the body) without a manual reload', async () => {
  await nav('要件定義書').click();
  await expect(page.getByTestId('spec-count')).toContainText('5');
  const file = path.join(work, 'docs', 'req.md');
  await fs.appendFile(file, '\n\n### REQ-099 外部から追加された要件\n重要度: 低\n');
  await expect(page.getByTestId('spec-count')).toContainText('6', { timeout: 10_000 });
  await expect(page.getByTestId('spec-items').locator('.spec-item').last()).toContainText('REQ-099');
  await expect(page.getByTestId('spec-items').locator('.spec-item').last()).toContainText('重要度 低');
  // removing it again goes back to 5
  const src = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, src.replace(/\n\n### REQ-099[\s\S]*$/, '\n'), 'utf8');
  await expect(page.getByTestId('spec-count')).toContainText('5', { timeout: 10_000 });
});

test('Quick View keeps the generic reader', async () => {
  const quick = await fs.mkdtemp(path.join(os.tmpdir(), 'andw-v04-quick-'));
  await fs.writeFile(path.join(quick, 'req.md'), '# 要件\n\n### REQ-001 ID入りでもQuick View\n', 'utf8');
  try {
    await openFolder(quick);
    await page.locator('.sidebar').getByText('req.md').first().click();
    await expect(article().locator('h1').first()).toContainText('要件');
    await expect(panel()).toHaveCount(0);
    await expect(page.locator('.outline .toc')).toBeVisible();
  } finally {
    await openFolder(work);
    await fs.rm(quick, { recursive: true, force: true });
  }
});

test('narrow window and long document: no horizontal overflow; the index follows the existing panel visibility', async () => {
  await nav('要件定義書').click();
  await expect(panel()).toBeVisible();
  await page.setViewportSize({ width: 1120, height: 800 });
  await expect(panel()).toBeVisible();
  const overflow = await page.locator('.outline').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 900, height: 800 }); // the outline column is hidden below 1080px, the index with it
  await expect(panel()).toBeHidden();
  await expect(article()).toBeVisible();
  await page.setViewportSize({ width: 1400, height: 860 });
});

test('PDF / print output is unaffected: body only, no index; originals unchanged', async () => {
  const before = await hashTree(work);
  await nav('要件定義書').click();
  await expect(panel()).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator('button[aria-label="印刷プレビューとPDF・HTML出力"]').evaluateAll((els) => (els as HTMLButtonElement[]).find((b) => !b.closest('[inert]'))?.click());
  await expect(page.locator('#andw-print .pd-paper')).toBeVisible({ timeout: 30_000 });
  const paper = page.locator('#andw-print .pd-paper');
  await expect(paper.locator('h3').first()).toContainText('REQ-001');
  expect(await paper.locator('.spec-index, [data-testid="spec-index"]').count()).toBe(0);
  const target = path.join(out, 'req.pdf');
  await app.evaluate(({ dialog }, t) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as typeof dialog.showSaveDialog; }, target);
  await page.getByRole('button', { name: 'PDFとして保存' }).click();
  await expect(page.locator('.pp-status.is-ok')).toContainText('PDFを保存しました', { timeout: 60_000 });
  const text = spawnSync('pdftotext', ['-layout', '-enc', 'UTF-8', target, '-'], { encoding: 'utf8' });
  if (text.error) throw new Error('pdftotext is required: ' + text.error.message);
  expect(text.stdout).toContain('REQ-001 ログインできる');
  expect(text.stdout).toContain('FR-10');
  expect(text.stdout).not.toContain('要件ID索引');
  expect(text.stdout).not.toContain('重複 ×2');
  expect(await hashTree(work)).toEqual(before);
  await page.keyboard.press('Escape');
});
