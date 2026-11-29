/**
 * Validation of relative paths written in ANDW.md and in Markdown links.
 *
 * This is the *syntactic* gate (docs/06_ANDW_SPEC.md §5). The main process
 * additionally resolves symlinks/junctions and re-checks the real path stays
 * inside the selected root (src/main/safe-fs.ts). Both layers are required.
 */

export type PathRejectReason =
  | 'empty'
  | 'too-long'
  | 'control-char'
  | 'backslash'
  | 'absolute'
  | 'scheme-or-drive'
  | 'parent-segment'
  | 'windows-reserved'
  | 'trailing-dot-or-space';

export type RelativePathResult =
  | { ok: true; normalized: string }
  | { ok: false; reason: PathRejectReason };

export const MAX_RELATIVE_PATH_LENGTH = 2048;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Validates a path relative to an ANDW.md (or the selected root) and returns a
 * normalized POSIX form without `.` segments, e.g. `./docs//a.md` → `docs/a.md`.
 *
 * Rejected: absolute paths, UNC (`//server`), drive letters, any `:` (URL schemes,
 * `file:`, NTFS alternate data streams), backslashes, `..` segments, control
 * characters, Windows reserved device names and segments ending in `.`/space.
 */
export function validateRelativePath(input: unknown): RelativePathResult {
  if (typeof input !== 'string' || input.trim().length === 0) return { ok: false, reason: 'empty' };
  if (input.length > MAX_RELATIVE_PATH_LENGTH) return { ok: false, reason: 'too-long' };
  if (CONTROL_CHARS.test(input)) return { ok: false, reason: 'control-char' };
  if (input.includes('\\')) return { ok: false, reason: 'backslash' };
  if (input.startsWith('/')) return { ok: false, reason: 'absolute' };
  if (input.includes(':')) return { ok: false, reason: 'scheme-or-drive' };

  const segments: string[] = [];
  for (const segment of input.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return { ok: false, reason: 'parent-segment' };
    if (WINDOWS_RESERVED.test(segment)) return { ok: false, reason: 'windows-reserved' };
    if (/[. ]$/.test(segment)) return { ok: false, reason: 'trailing-dot-or-space' };
    segments.push(segment);
  }
  if (segments.length === 0) return { ok: false, reason: 'empty' };
  return { ok: true, normalized: segments.join('/') };
}

/** Joins a normalized directory (may be '') with a normalized relative path. */
export function joinRelative(dir: string, rel: string): string {
  return dir === '' ? rel : `${dir}/${rel}`;
}

/** Parent directory of a normalized relative path ('' for top-level entries). */
export function dirnameRelative(rel: string): string {
  const index = rel.lastIndexOf('/');
  return index === -1 ? '' : rel.slice(0, index);
}

/**
 * Resolves a Markdown link target against the directory of the current document.
 * `..` is allowed here, but the result may never climb above the root.
 * Returns null when the target escapes the root or is syntactically unsafe.
 */
export function resolveLinkTarget(currentDocPath: string, target: string): string | null {
  if (target.length === 0 || target.length > MAX_RELATIVE_PATH_LENGTH) return null;
  if (CONTROL_CHARS.test(target) || target.includes('\\') || target.includes(':')) return null;
  if (target.startsWith('/')) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    return null;
  }
  if (CONTROL_CHARS.test(decoded) || decoded.includes('\\') || decoded.includes(':')) return null;

  const stack = dirnameRelative(currentDocPath).split('/').filter(Boolean);
  for (const segment of decoded.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(segment);
  }
  if (stack.length === 0) return null;
  const check = validateRelativePath(stack.join('/'));
  return check.ok ? check.normalized : null;
}

export const PATH_REJECT_MESSAGES: Record<PathRejectReason, string> = {
  empty: 'パスが空です。',
  'too-long': 'パスが長すぎます（2048文字以内）。',
  'control-char': 'パスに制御文字が含まれています。',
  backslash: '区切り文字は「/」を使用してください（「\\」は使用できません）。',
  absolute: '絶対パスは使用できません。ANDW.mdからの相対パスを指定してください。',
  'scheme-or-drive': 'ドライブ名・URL・「:」を含むパスは使用できません。',
  'parent-segment': '「..」で上位フォルダへ出るパスは使用できません。',
  'windows-reserved': 'Windowsの予約名（CON、NUL等）は使用できません。',
  'trailing-dot-or-space': '末尾が「.」または空白のフォルダ名・ファイル名は使用できません。',
};
