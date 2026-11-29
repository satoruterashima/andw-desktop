/**
 * Shared contract and pure helpers for PDF / static HTML export (docs/07_RENDER_EXPORT.md).
 * The renderer builds the document from the same mdast tree it shows on screen; the main process only validates and writes.
 */

export const EXPORT_ASSETS_TOKEN = '@@ANDW_ASSETS_DIR@@';
export const MAX_EXPORT_HTML_BYTES = 40 * 1024 * 1024;
export const MAX_EXPORT_SVG_BYTES = 4 * 1024 * 1024;
export const MAX_EXPORT_ASSETS = 200;

export const IMAGE_ASSET_NAME = /^img-\d{3}\.(png|jpe?g|gif|webp)$/;
export const DIAGRAM_ASSET_NAME = /^diagram-\d{3}\.svg$/;

export type PdfOrientation = 'portrait' | 'landscape';

/** Print layout chosen in the preview. Defaults reproduce the original export: A4 portrait, no cover, no table of contents. */
export interface PdfLayoutOptions {
  orientation: PdfOrientation;
  cover: boolean;
  toc: boolean;
}
export const DEFAULT_PDF_LAYOUT: PdfLayoutOptions = { orientation: 'portrait', cover: false, toc: false };

export interface PdfExportRequest {
  /** Suggested file name without extension (the user can change it in the save dialog). */
  suggestedName: string;
  /** A4 orientation; anything other than 'landscape' is treated as portrait. */
  orientation?: PdfOrientation;
}

/** Only an exact 'landscape' selects landscape; validated in the main process too (the renderer is not trusted). */
export const isLandscape = (value: unknown): boolean => value === 'landscape';

export interface HtmlExportRequest {
  suggestedName: string;
  rootId: string;
  /** Full HTML document. Asset references look like `@@ANDW_ASSETS_DIR@@/img-001.png` and are rewritten by the main process. */
  html: string;
  /** Root-relative image paths to copy, under the file names used in `html`. */
  images: { name: string; path: string }[];
  /** Mermaid SVGs rendered by the sandbox, under the file names used in `html`. */
  diagrams: { name: string; svg: string }[];
}

export type ExportResult =
  | { status: 'saved'; path: string; assets: number; pages?: number }
  | { status: 'canceled' }
  | { status: 'error'; message: string };

/** A file name (no directory, no extension) that is safe on Windows / macOS / Linux. */
export function exportBaseName(title: string | null | undefined, fallback = 'document'): string {
  const cleaned = (title ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
    .trim();
  if (!cleaned || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned)) return fallback;
  return cleaned;
}

/**
 * Validates an SVG produced by the Mermaid sandbox before it is written to disk as a standalone file.
 * It is only ever referenced through <img> (scripts never run there), but we still refuse anything that is not plain drawing markup.
 * Returns the SVG with an XML declaration, or null when it is not acceptable.
 */
export function validateDiagramSvg(svg: unknown): string | null {
  if (typeof svg !== 'string' || svg.length < 20 || svg.length > MAX_EXPORT_SVG_BYTES) return null;
  const s = svg.trim().replace(/^<\?xml[^>]*\?>\s*/i, ''); // idempotent: an already-declared SVG validates again
  if (!/^<svg[\s>]/i.test(s) || !/<\/svg>\s*$/i.test(s)) return null;
  if (/<\s*(script|iframe|object|embed|link|meta|base|audio|video|animate|set)\b/i.test(s)) return null;
  if (/<!ENTITY|<!DOCTYPE/i.test(s)) return null;
  // Event attributes, javascript: and external references are looked for in tags (attributes) and <style> contents only.
  if (!svgReferencesAreSafe(s)) return null;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${s}\n`;
}

/** One markup token: a comment, or a tag whose quoted attribute values may contain `>`. Everything between tokens is character data. */
const SVG_TOKEN = /<!--[\s\S]*?-->|<(?:[^>"']|"[^"]*"|'[^']*')*>/g;
/** A CSS reference that can load something: anything but a same-file fragment (`#id`) or an embedded `data:` URI. */
const CSS_EXTERNAL_URL = /url\(\s*(?!["']?(?:#|data:))/i;

/**
 * Plain text (Mermaid labels such as "url(https://example.com)", "URL(input)" or "turn on=1") is character data of an SVG that is only
 * ever loaded through <img>: it cannot load anything, so it must not be rejected. What can reference a resource is checked strictly:
 * every tag (event attributes, javascript:, url() in presentation attributes / style="", href / src values) and the contents of <style>
 * (url(), @import, expression()). Quoted attribute values are tokenised properly so a `>` inside one cannot hide a reference, and markup
 * that cannot be tokenised (a stray `<`, an unterminated quote) is refused.
 */
function svgReferencesAreSafe(s: string): boolean {
  let pos = 0;
  let inStyle = false;
  const textOk = (text: string): boolean => {
    if (text.includes('<')) return false;
    if (!inStyle) return true;
    const css = text.replace(/<!\[CDATA\[|\]\]>/g, '');
    return !(CSS_EXTERNAL_URL.test(css) || /@import|javascript:|expression\s*\(/i.test(css));
  };
  for (const m of s.matchAll(SVG_TOKEN)) {
    const at = m.index ?? 0;
    if (!textOk(s.slice(pos, at))) return false;
    pos = at + m[0].length;
    const tag = m[0];
    if (tag.startsWith('<!--')) continue;
    if (/\son[a-z]+\s*=/i.test(tag) || /javascript:/i.test(tag) || CSS_EXTERNAL_URL.test(tag)) return false;
    for (const ref of tag.match(/(?:xlink:href|href|src)\s*=\s*["']([^"']*)["']/gi) ?? []) {
      const value = /=\s*["']([^"']*)["']/.exec(ref)?.[1] ?? '';
      if (!(value.startsWith('#') || /^data:image\/(png|jpeg|gif|webp);base64,/i.test(value))) return false;
    }
    if (/^<style[\s>]/i.test(tag)) inStyle = !tag.endsWith('/>');
    else if (/^<\/style\s*>/i.test(tag)) inStyle = false;
  }
  return textOk(s.slice(pos));
}

/** Replaces the assets token in `src="…"` attributes only (never inside text). */
export function resolveAssetTokens(html: string, assetsDirName: string): string {
  const dir = encodeURIComponent(assetsDirName);
  return html.split(`src="${EXPORT_ASSETS_TOKEN}/`).join(`src="${dir}/`);
}
