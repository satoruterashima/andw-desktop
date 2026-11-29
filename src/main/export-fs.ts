/**
 * Writes the static HTML bundle (`name.html` + `name_assets/`). No Electron imports: exercised directly by integration tests.
 * Only files this export itself produces are written (never deletes, never touches the Markdown source or anything else).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DIAGRAM_ASSET_NAME, EXPORT_ASSETS_TOKEN, IMAGE_ASSET_NAME, MAX_EXPORT_ASSETS, MAX_EXPORT_HTML_BYTES, resolveAssetTokens, validateDiagramSvg, type HtmlExportRequest } from '../shared/export';
import { readImageInsideRoot } from './safe-fs';

export type HtmlPlan = { ok: true; images: { name: string; path: string }[]; diagrams: { name: string; svg: string }[] } | { ok: false; message: string };

/** Validates an export request (shape, names, sizes, SVG content). Pure. */
export function planHtmlExport(req: unknown): HtmlPlan {
  const r = req as Partial<HtmlExportRequest> | null;
  if (!r || typeof r !== 'object' || typeof r.html !== 'string' || !Array.isArray(r.images) || !Array.isArray(r.diagrams)) return { ok: false, message: '出力要求の形式が正しくありません。' };
  if (r.html.length === 0 || Buffer.byteLength(r.html, 'utf8') > MAX_EXPORT_HTML_BYTES) return { ok: false, message: '出力するHTMLが空か、大きすぎます。' };
  if (r.images.length > MAX_EXPORT_ASSETS || r.diagrams.length > MAX_EXPORT_ASSETS) return { ok: false, message: '画像または図の数が多すぎます。' };
  // Structural check (the document is generated from escaped text, so a real <script> tag / event attribute / javascript: URL must never appear;
  // the same words inside escaped text, e.g. a code block about XSS, are harmless and allowed).
  if (/<script[\s>]|<[a-z][^>]*\son[a-z]+\s*=|(?:href|src)\s*=\s*["']\s*javascript:/i.test(r.html)) return { ok: false, message: '安全でない内容（スクリプト等）が含まれているため出力を中止しました。' };
  const images: { name: string; path: string }[] = [];
  const names = new Set<string>();
  for (const item of r.images) {
    if (!item || typeof item.name !== 'string' || typeof item.path !== 'string' || !IMAGE_ASSET_NAME.test(item.name) || names.has(item.name)) return { ok: false, message: '画像の指定が正しくありません。' };
    names.add(item.name);
    images.push({ name: item.name, path: item.path.slice(0, 2048) });
  }
  const diagrams: { name: string; svg: string }[] = [];
  for (const item of r.diagrams) {
    if (!item || typeof item.name !== 'string' || !DIAGRAM_ASSET_NAME.test(item.name) || names.has(item.name)) return { ok: false, message: '図の指定が正しくありません。' };
    const svg = validateDiagramSvg(item.svg);
    if (svg === null) return { ok: false, message: `図（${item.name}）に安全でない内容が含まれているため出力を中止しました。` };
    names.add(item.name);
    diagrams.push({ name: item.name, svg });
  }
  return { ok: true, images, diagrams };
}

export function assetsDirFor(htmlPath: string): string {
  const parsed = path.parse(htmlPath);
  return path.join(parsed.dir, `${parsed.name}_assets`);
}

/**
 * Writes assets first, the HTML last (a half-written bundle never looks complete).
 * The caller has already confirmed with the user when the assets folder exists.
 */
export async function writeHtmlBundle(realRoot: string, htmlPath: string, req: HtmlExportRequest, plan: Extract<HtmlPlan, { ok: true }>, ops: BundleFs = nodeBundleFs): Promise<{ assets: number }> {
  const dir = assetsDirFor(htmlPath);
  // Refuse dangerous targets BEFORE anything is written (symlink / junction / non-regular file, an assets folder that is a link).
  await assertSafeFileTarget(htmlPath);
  await assertSafeAssetsDir(dir);
  for (const name of [...plan.images.map((i) => i.name), ...plan.diagrams.map((d) => d.name)]) await assertSafeFileTarget(path.join(dir, name));
  const html = resolveAssetTokens(req.html, path.basename(dir));
  if (html.includes(EXPORT_ASSETS_TOKEN)) throw new Error('unresolved assets token');
  // Read every image first so a failure writes nothing.
  const files: { name: string; data: Buffer }[] = [];
  for (const image of plan.images) {
    const res = await readImageInsideRoot(realRoot, image.path);
    if (!res.ok) throw new Error(`画像を読み込めませんでした（${image.path}）：${res.message}`);
    const base64 = res.dataUrl.slice(res.dataUrl.indexOf(',') + 1);
    files.push({ name: image.name, data: Buffer.from(base64, 'base64') });
  }
  for (const diagram of plan.diagrams) files.push({ name: diagram.name, data: Buffer.from(diagram.svg, 'utf8') });
  const entries: BundleEntry[] = [...files.map((f) => ({ target: path.join(dir, f.name), data: f.data })), { target: htmlPath, data: Buffer.from(html, 'utf8') }];
  await commitBundle(entries, dir, ops);
  return { assets: files.length };
}

/** The few file operations the commit needs; injectable so tests can make any step fail (write error, locked file, full disk…). */
export interface BundleFs {
  writeFile(p: string, data: Buffer): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(p: string): Promise<void>;
  mkdir(p: string): Promise<void>;
  rmdir(p: string): Promise<void>;
  readdir(p: string): Promise<string[]>;
}
const nodeBundleFs: BundleFs = {
  writeFile: (p, data) => fs.writeFile(p, data, { flag: 'wx' }), // 'wx': never write through something that appeared at the staging name
  rename: (from, to) => fs.rename(from, to),
  rm: (p) => fs.rm(p, { force: true }),
  mkdir: async (p) => void (await fs.mkdir(p, { recursive: true })),
  rmdir: (p) => fs.rmdir(p),
  readdir: (p) => fs.readdir(p),
};
interface BundleEntry { target: string; data: Buffer }
/** An interrupted export can leave `<name>.andw-new-<id>` (staged, never part of the output) or `<name>.andw-old-<id>` (the previous version). */
const STALE_STAGED = /^(.+)\.andw-new-[0-9a-f]{8}$/;

/**
 * The HTML and every asset are ONE output generation.
 *   1. stage   — every new file is written next to its target under a temporary name (nothing existing is touched; a failure here only removes the temporary files);
 *   2. commit  — each existing target is renamed to a backup, then its staged file is renamed into place (assets first, the HTML last);
 *   3. any failure in 2 rolls everything back (new files removed, backups renamed back), so the previous bundle is intact;
 *   4. success deletes the backups. A rename is atomic per file, so there is no window where a half-written file is visible.
 * If even the rollback fails (e.g. a file is locked), the error names the backup files that still hold the previous version.
 */
async function commitBundle(entries: BundleEntry[], assetsDir: string, ops: BundleFs): Promise<void> {
  const gen = randomBytes(4).toString('hex');
  const hasAssets = entries.length > 1;
  const dirExisted = await pathExists(assetsDir);
  await removeStaleStaged(entries, ops);

  const tmpOf = (target: string) => `${target}.andw-new-${gen}`;
  const staged: string[] = [];
  const dropStaged = async (list: string[]) => void (await Promise.allSettled(list.map((p) => ops.rm(p))));
  try {
    if (hasAssets) await ops.mkdir(assetsDir);
    for (const e of entries) {
      const tmp = tmpOf(e.target);
      staged.push(tmp);
      await ops.writeFile(tmp, e.data);
    }
  } catch (error) {
    await dropStaged(staged);
    if (hasAssets && !dirExisted) await ops.rmdir(assetsDir).catch(() => undefined);
    throw new Error(`書き込みに失敗したため中止しました。既存の出力は変更していません。（${reason(error)}）`);
  }

  const journal: { target: string; tmp: string; backup: string | null; placed: boolean }[] = [];
  try {
    for (const e of entries) {
      const item = { target: e.target, tmp: tmpOf(e.target), backup: null as string | null, placed: false };
      journal.push(item);
      if (await pathExists(e.target)) {
        const backup = `${e.target}.andw-old-${gen}`;
        await ops.rename(e.target, backup);
        item.backup = backup;
      }
      await ops.rename(item.tmp, e.target);
      item.placed = true;
    }
  } catch (error) {
    const stuck: string[] = [];
    for (const item of [...journal].reverse()) {
      try {
        if (item.placed) await ops.rm(item.target);
        if (item.backup) await ops.rename(item.backup, item.target);
      } catch {
        stuck.push(item.backup ? path.basename(item.backup) : path.basename(item.target));
      }
    }
    await dropStaged(staged); // whatever was not renamed away (renamed files no longer exist under the temporary name; force-remove ignores that)
    if (hasAssets && !dirExisted) await ops.rmdir(assetsDir).catch(() => undefined);
    if (stuck.length > 0) {
      throw new Error(`書き込みに失敗し、元の状態への復旧も一部できませんでした。以前のファイルは次の名前で残っています：${stuck.slice(0, 4).join('、')}（${reason(error)}）`);
    }
    throw new Error(`書き込みに失敗したため中止し、既存の出力を元の状態に戻しました。（${reason(error)}）`);
  }
  await Promise.allSettled(journal.map((j) => (j.backup ? ops.rm(j.backup) : Promise.resolve())));
}

const reason = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code ? String(code) : error instanceof Error ? error.message.slice(0, 60) : 'unknown';
};

/** Removes only leftover staging files of this very export's targets (a previous run that was interrupted); previous-version backups are kept. */
async function removeStaleStaged(entries: BundleEntry[], ops: BundleFs): Promise<void> {
  const byDir = new Map<string, Set<string>>();
  for (const e of entries) {
    const dir = path.dirname(e.target);
    if (!byDir.has(dir)) byDir.set(dir, new Set());
    byDir.get(dir)!.add(path.basename(e.target));
  }
  for (const [dir, names] of byDir) {
    let list: string[];
    try {
      list = await ops.readdir(dir);
    } catch {
      continue;
    }
    for (const name of list) {
      const m = STALE_STAGED.exec(name);
      if (m && names.has(m[1]!)) await ops.rm(path.join(dir, name)).catch(() => undefined);
    }
  }
}

/** True when ANYTHING (including a dangling symlink) is at `p`. lstat: never follows links. */
export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

export class UnsafeTargetError extends Error {}

/**
 * An existing output file may be overwritten only when it is a plain regular file: a symbolic link / Windows junction
 * (lstat reports both as links) or a directory / device / other special file is refused, so a write can never be redirected.
 * A missing file is fine (it will be created). Hard-linked files (nlink > 1) are refused too: writing would change the other name.
 */
export async function assertSafeFileTarget(p: string): Promise<void> {
  let st;
  try {
    st = await fs.lstat(p);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new UnsafeTargetError(`出力先を確認できませんでした：${path.basename(p)}`);
  }
  if (st.isSymbolicLink()) throw new UnsafeTargetError(`出力先がシンボリックリンク／ジャンクションのため中止しました：${path.basename(p)}`);
  if (!st.isFile()) throw new UnsafeTargetError(`出力先が通常のファイルではないため中止しました：${path.basename(p)}`);
  if (st.nlink > 1) throw new UnsafeTargetError(`出力先に別名（ハードリンク）があるため中止しました：${path.basename(p)}`);
}

/** The assets folder, when it already exists, must be a real directory (not a link) whose real path is where we think it is. */
export async function assertSafeAssetsDir(dir: string): Promise<void> {
  let st;
  try {
    st = await fs.lstat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new UnsafeTargetError('アセットフォルダを確認できませんでした。');
  }
  if (st.isSymbolicLink()) throw new UnsafeTargetError(`アセットフォルダがシンボリックリンク／ジャンクションのため中止しました：${path.basename(dir)}`);
  if (!st.isDirectory()) throw new UnsafeTargetError(`同名のアセットフォルダ位置に通常のフォルダ以外があるため中止しました：${path.basename(dir)}`);
  const real = await fs.realpath(dir);
  const expected = path.join(await fs.realpath(path.dirname(dir)), path.basename(dir));
  if (real.toLowerCase() !== expected.toLowerCase()) throw new UnsafeTargetError('アセットフォルダの実体が想定の場所ではないため中止しました。');
}
