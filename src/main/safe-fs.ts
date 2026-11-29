/**
 * Root-bounded, read-only file access (docs/10_SECURITY_PRIVACY.md).
 * No Electron imports: this module is exercised directly by integration tests.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { MAX_DOCUMENT_BYTES, MAX_IMAGE_BYTES, MAX_LINK_CHECKS, type LinkCheckResult, type ReadDocumentResult, type ReadErrorCode, type ReadImageErrorCode, type ReadImageResult } from '../shared/ipc';
import { imageMimeForExt } from '../shared/images';
import { resolveLinkTarget, validateRelativePath } from '../shared/relative-path';

export const MARKDOWN_EXTENSIONS = ['.md', '.markdown'];

/** True when `candidate` is `root` itself or inside it (Windows: case-insensitive). */
export function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** The subset of error codes `resolveInsideRoot` itself can produce; shared by documents and images. */
export type ResolveErrorCode = Extract<ReadErrorCode, 'invalid-path' | 'outside-root' | 'not-found'>;

export type ResolveResult =
  | { ok: true; realPath: string; normalized: string }
  | { ok: false; code: ResolveErrorCode };

/**
 * Resolves a root-relative path to a real path, following symlinks/junctions,
 * and refuses anything whose real location is outside the real root.
 */
export async function resolveInsideRoot(realRoot: string, relative: string): Promise<ResolveResult> {
  const checked = validateRelativePath(relative);
  if (!checked.ok) return { ok: false, code: 'invalid-path' };
  const joined = path.join(realRoot, ...checked.normalized.split('/'));
  if (!isInsideRoot(realRoot, joined)) return { ok: false, code: 'outside-root' };
  let real: string;
  try {
    real = await fs.realpath(joined);
  } catch {
    return { ok: false, code: 'not-found' };
  }
  if (!isInsideRoot(realRoot, real)) return { ok: false, code: 'outside-root' };
  return { ok: true, realPath: real, normalized: checked.normalized };
}

export type ReadBytesResult =
  | { ok: true; path: string; bytes: Buffer; size: number; mtimeMs: number }
  | { ok: false; path: string; code: ReadErrorCode };

/**
 * The raw bytes of a Markdown document, confined to the root exactly like `readMarkdownInsideRoot` (no links out, regular file, extension) but
 * WITHOUT decoding: the caller validates the bytes (NUL, UTF-8) before any text exists, so an invalid sequence can never be turned into U+FFFD
 * and shown as if it were content. `maxBytes` is checked on the file size before anything is read. Used by the diff view only; the document view keeps
 * its own reader and behaviour.
 */
export async function readMarkdownBytesInsideRoot(realRoot: string, relative: string, maxBytes: number = MAX_DOCUMENT_BYTES): Promise<ReadBytesResult> {
  const fail = (code: ReadErrorCode): ReadBytesResult => ({ ok: false, path: relative, code });
  const resolved = await resolveInsideRoot(realRoot, relative);
  if (!resolved.ok) return fail(resolved.code);
  if (!MARKDOWN_EXTENSIONS.includes(path.extname(resolved.realPath).toLowerCase())) return fail('not-markdown');
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(resolved.realPath, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) return fail('not-found');
    if (stat.size > maxBytes) return fail('too-large');
    const bytes = await handle.readFile();
    if (bytes.length > maxBytes) return fail('too-large'); // grew while it was being read
    return { ok: true, path: resolved.normalized, bytes, size: bytes.length, mtimeMs: stat.mtimeMs };
  } catch {
    return fail('read-failed');
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

const READ_ERROR_MESSAGES: Record<ReadErrorCode, string> = {
  'unknown-root': 'このフォルダはもう開かれていません。フォルダを開き直してください。',
  'invalid-path': 'パスの形式が安全でないため読み込みませんでした。',
  'not-found': 'ファイルが見つかりません。移動・削除された可能性があります。',
  'outside-root': '選択したフォルダの外を指しているため読み込みませんでした（リンク先を含む）。',
  'not-markdown': 'Markdownファイル（.md / .markdown）ではないため表示できません。',
  'too-large': 'ファイルが大きすぎるため表示を中止しました（10MBまで）。',
  'read-failed': 'ファイルを読み込めませんでした。アクセス権やロック状態を確認してください。',
};

export function readErrorMessage(code: ReadErrorCode): string {
  return READ_ERROR_MESSAGES[code];
}

/** Reads a Markdown document inside the root. Read-only; never creates or modifies files. */
export async function readMarkdownInsideRoot(realRoot: string, relative: string): Promise<ReadDocumentResult> {
  const fail = (code: ReadErrorCode): ReadDocumentResult => ({ ok: false, path: relative, code, message: readErrorMessage(code) });
  const resolved = await resolveInsideRoot(realRoot, relative);
  if (!resolved.ok) return fail(resolved.code);
  if (!MARKDOWN_EXTENSIONS.includes(path.extname(resolved.realPath).toLowerCase())) return fail('not-markdown');

  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(resolved.realPath, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) return fail('not-found');
    if (stat.size > MAX_DOCUMENT_BYTES) return fail('too-large');
    const content = await handle.readFile({ encoding: 'utf8' });
    return { ok: true, path: resolved.normalized, content, size: stat.size, modifiedAt: stat.mtime.toISOString() };
  } catch {
    return fail('read-failed');
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

const READ_IMAGE_ERROR_MESSAGES: Record<ReadImageErrorCode, string> = {
  'unknown-root': 'このフォルダはもう開かれていません。フォルダを開き直してください。',
  'invalid-path': 'パスの形式が安全でないため読み込みませんでした。',
  'not-found': '画像が見つかりません。移動・削除された可能性があります。',
  'outside-root': '選択したフォルダの外を指しているため読み込みませんでした（リンク先を含む）。',
  'not-supported': '対応形式（PNG / JPEG / GIF / WEBP）ではないため表示できません。',
  'too-large': '画像が大きすぎるため表示を中止しました（8MBまで）。',
  'read-failed': '画像を読み込めませんでした。アクセス権やロック状態を確認してください。',
};

export function readImageErrorMessage(code: ReadImageErrorCode): string {
  return READ_IMAGE_ERROR_MESSAGES[code];
}

/** Reads a raster image inside the root and returns it as a `data:` URL. Read-only. */
export async function readImageInsideRoot(realRoot: string, relative: string): Promise<ReadImageResult> {
  const fail = (code: ReadImageErrorCode): ReadImageResult => ({ ok: false, code, message: readImageErrorMessage(code) });
  const resolved = await resolveInsideRoot(realRoot, relative);
  if (!resolved.ok) return fail(resolved.code);
  const mime = imageMimeForExt(path.extname(resolved.realPath));
  if (!mime) return fail('not-supported');

  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(resolved.realPath, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) return fail('not-found');
    if (stat.size > MAX_IMAGE_BYTES) return fail('too-large');
    const buffer = await handle.readFile();
    return { ok: true, dataUrl: `data:${mime};base64,${buffer.toString('base64')}` };
  } catch {
    return fail('read-failed');
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** Reads the beginning of a document to extract its first H1 (sidebar titles). */
export async function readHeadingTitle(realPath: string): Promise<string | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(realPath, 'r');
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const head = buffer.subarray(0, bytesRead).toString('utf8');
    const match = /^#[ \t]+(.+?)[ \t#]*$/m.exec(head.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ''));
    return match?.[1]?.replace(/[*_`]/g, '').trim().slice(0, 160) || undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Checks bare relative paths found in a document (ADR-028). Read-only:
 * a candidate is tried relative to the document's folder, then relative to the
 * root; everything goes through resolveInsideRoot (symlink/junction-safe).
 */
export async function checkBareLinks(realRoot: string, docPath: string, texts: unknown[]): Promise<LinkCheckResult[]> {
  const results: LinkCheckResult[] = [];
  for (const raw of texts.slice(0, MAX_LINK_CHECKS)) {
    const text = typeof raw === 'string' ? raw.slice(0, 512) : '';
    const wantsFolder = text.length > 1 && text.endsWith('/');
    if (!text || (!wantsFolder && !/\.(md|markdown)$/i.test(text))) {
      results.push({ state: 'not-document', text, reason: 'Markdown文書（.md）ではありません。' });
      continue;
    }
    const candidates: string[] = [];
    const docRelative = resolveLinkTarget(docPath, text);
    if (docRelative !== null) candidates.push(docRelative);
    if (!text.startsWith('.')) {
      const rootRelative = validateRelativePath(text);
      if (rootRelative.ok && !candidates.includes(rootRelative.normalized)) candidates.push(rootRelative.normalized);
    }
    if (candidates.length === 0) {
      results.push({ state: 'blocked', text, reason: '開いているフォルダの外を指しているため開けません。' });
      continue;
    }
    let outside = false;
    let hit: LinkCheckResult | null = null;
    for (const candidate of candidates) {
      const resolved = await resolveInsideRoot(realRoot, candidate);
      if (resolved.ok) {
        const stat = await fs.stat(resolved.realPath).catch(() => null);
        if (!wantsFolder && stat?.isFile()) {
          hit = { state: 'ok', text, path: resolved.normalized };
          break;
        }
        if (wantsFolder && stat?.isDirectory()) {
          hit = { state: 'ok', text, path: resolved.normalized, kind: 'folder' };
          break;
        }
      } else if (resolved.code === 'outside-root') outside = true;
    }
    results.push(
      hit ??
        (outside
          ? { state: 'blocked', text, reason: '開いているフォルダの外を指しているため開けません。' }
          : { state: 'missing', text, reason: `見つかりません：${text} はこのフォルダ内に存在しません。` }),
    );
  }
  return results;
}
