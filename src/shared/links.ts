/**
 * Classifies a Markdown link target (docs/10_SECURITY_PRIVACY.md — リンク).
 * - `#fragment`            → in-page anchor
 * - relative `.md` path    → open another document inside the same root
 * - http(s) URL            → external, opened only after a confirmation dialog in main
 * - anything else          → blocked (file:, javascript:, data:, absolute paths, root escape…)
 */
import { resolveLinkTarget } from './relative-path';
import { IMAGE_MIME_BY_EXT } from './images';

export type LinkTarget =
  | { kind: 'anchor'; fragment: string }
  | { kind: 'document'; path: string; fragment: string | null }
  | { kind: 'external'; url: string }
  | { kind: 'blocked'; reason: 'scheme' | 'outside-root' | 'not-markdown' | 'invalid' };

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

export function classifyLink(href: string, currentDocPath: string): LinkTarget {
  const raw = href.trim();
  if (raw.length === 0 || raw.length > 2048) return { kind: 'blocked', reason: 'invalid' };
  if (raw.startsWith('#')) return { kind: 'anchor', fragment: safeDecode(raw.slice(1)) };

  const scheme = SCHEME.exec(raw)?.[1]?.toLowerCase();
  if (scheme) {
    if (scheme === 'http' || scheme === 'https') {
      try {
        return { kind: 'external', url: new URL(raw).toString() };
      } catch {
        return { kind: 'blocked', reason: 'invalid' };
      }
    }
    return { kind: 'blocked', reason: 'scheme' };
  }
  if (raw.startsWith('//') || raw.startsWith('/') || raw.startsWith('\\')) return { kind: 'blocked', reason: 'outside-root' };

  const hashIndex = raw.indexOf('#');
  const withoutHash = hashIndex === -1 ? raw : raw.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? null : safeDecode(raw.slice(hashIndex + 1));
  const pathPart = withoutHash.split('?')[0] ?? '';
  if (pathPart === '') return fragment !== null ? { kind: 'anchor', fragment } : { kind: 'blocked', reason: 'invalid' };

  const resolved = resolveLinkTarget(currentDocPath, pathPart);
  if (resolved === null) return { kind: 'blocked', reason: 'outside-root' };
  if (!/\.(md|markdown)$/i.test(resolved)) return { kind: 'blocked', reason: 'not-markdown' };
  return { kind: 'document', path: resolved, fragment };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export const BLOCKED_LINK_MESSAGES: Record<Extract<LinkTarget, { kind: 'blocked' }>['reason'], string> = {
  scheme: 'このリンク形式（file: / javascript: / data: 等）は安全のため開けません。',
  'outside-root': '開いているフォルダの外を指すリンクは開けません。',
  'not-markdown': 'Markdown以外のファイルへのリンクはP0では開けません。',
  invalid: 'リンク先の形式が正しくありません。',
};

/**
 * Classifies a Markdown image source. Unlike links, external (http/https)
 * images are never fetched automatically — only a local, root-relative path
 * to a supported raster format is displayed (docs/10_SECURITY_PRIVACY.md:
 * 「外部画像・フォントの自動取得禁止」).
 */
export type ImageTarget = { kind: 'local'; path: string } | { kind: 'blocked'; reason: 'external' | 'scheme' | 'outside-root' | 'not-supported' | 'invalid' };

export function classifyImage(src: string, currentDocPath: string): ImageTarget {
  const raw = src.trim();
  if (raw.length === 0 || raw.length > 2048) return { kind: 'blocked', reason: 'invalid' };

  const scheme = SCHEME.exec(raw)?.[1]?.toLowerCase();
  if (scheme === 'http' || scheme === 'https') return { kind: 'blocked', reason: 'external' };
  if (scheme) return { kind: 'blocked', reason: 'scheme' };
  if (raw.startsWith('//') || raw.startsWith('/') || raw.startsWith('\\')) return { kind: 'blocked', reason: 'outside-root' };

  const pathPart = raw.split('#')[0]?.split('?')[0] ?? '';
  if (pathPart === '') return { kind: 'blocked', reason: 'invalid' };

  const resolved = resolveLinkTarget(currentDocPath, pathPart);
  if (resolved === null) return { kind: 'blocked', reason: 'outside-root' };
  const dot = resolved.lastIndexOf('.');
  const ext = dot === -1 ? '' : resolved.slice(dot).toLowerCase();
  if (!IMAGE_MIME_BY_EXT[ext]) return { kind: 'blocked', reason: 'not-supported' };
  return { kind: 'local', path: resolved };
}

export const BLOCKED_IMAGE_MESSAGES: Record<Extract<ImageTarget, { kind: 'blocked' }>['reason'], string> = {
  external: '外部URLの画像は自動取得しません。安全のため表示を省略しています。',
  scheme: 'この画像形式（data: 等）は安全のため表示できません。',
  'outside-root': '開いているフォルダの外を指す画像は表示できません。',
  'not-supported': '対応形式（PNG / JPEG / GIF / WEBP）ではないため表示できません（SVGは安全確認のため今後対応予定）。',
  invalid: '画像パスの形式が正しくありません。',
};
