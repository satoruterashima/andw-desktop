/**
 * Runs inside a sandboxed, opaque-origin iframe (see index.html). Receives a
 * Mermaid source string from the parent via postMessage, renders it with
 * Mermaid's own `strict` security level (no clicks, no raw HTML in labels),
 * and reports back only the rendered pixel height — the SVG itself never
 * leaves this frame, so the parent app never parses untrusted SVG markup.
 *
 * Each request carries a unique `id` (not just a per-component id — the
 * parent mints a fresh one per render call). `mermaid.render()` cannot
 * actually be cancelled mid-flight, so if the user changes the document or
 * theme again before a render settles, `latestRequestId` lets a stale
 * resolution be recognised and discarded instead of clobbering whatever the
 * newer request already drew.
 */
import mermaid from 'mermaid';
import { sanitizeMermaidVars, toMermaidThemeVariables, type MermaidVars } from '../../shared/mermaid-theme';

const MAX_SOURCE_LENGTH = 20_000;

type RenderRequest = { type: 'render'; id: string; code: string; theme: 'dark' | 'light'; vars?: unknown; forExport?: boolean };
/** `svg` / `width` are only present for an export render: a standalone, script-free SVG string for print / static HTML. */
type RenderedReply = { type: 'rendered'; id: string; height: number; svg?: string; width?: number };
type ErrorReply = { type: 'error'; id: string; message: string };
type SizeReply = { type: 'size'; id: string; height: number };
type ZoomMode = 'fit' | 'in' | 'out';

const root = document.getElementById('root')!;
let initializedKey: string | null = null;
let latestRequestId = '';

const EXPORT_FONT = '"Yu Gothic UI", "Yu Gothic", "Meiryo", "Hiragino Sans", "Noto Sans JP", "Segoe UI", sans-serif';

function ensureTheme(theme: 'dark' | 'light', vars: MermaidVars | null, forExport = false): void {
  const key = `${forExport ? 'x:' : ''}${vars ? JSON.stringify(vars) : theme}`;
  if (initializedKey === key) return;
  initializedKey = key;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    // With validated colours from the parent: 'base' + themeVariables (diagram matches the app theme).
    // Without: Mermaid's own dark/default theme.
    theme: vars ? 'base' : theme === 'dark' ? 'dark' : 'default',
    ...(vars ? { themeVariables: toMermaidThemeVariables(vars) } : {}),
    // Constant string (never derived from input): readable edge labels and a crisper stroke.
    themeCSS: '.edgeLabel { padding: 2px 6px; } .node rect, .node polygon, .node path, .node circle { stroke-width: 1.5px; }',
    // Export: an explicit CJK font stack (a standalone SVG has nothing to inherit from) and plain SVG text instead of
    // foreignObject HTML labels, which render unreliably inside <img> / standalone files.
    fontFamily: forExport ? EXPORT_FONT : 'inherit',
    ...(forExport ? { htmlLabels: false } : {}),
    // Natural-size SVG (we fit/zoom it ourselves) and wider node text so labels wrap less.
    flowchart: { useMaxWidth: false, wrappingWidth: 420, ...(forExport ? { htmlLabels: false } : {}) },
    // Defense in depth against pathological diagrams tying up this frame's
    // CPU for a long time: reject oversized input before dagre's layout
    // pass, rather than only bounding the raw source string length.
    maxTextSize: 20_000,
    maxEdges: 400,
  });
}

// Mermaid's messages are multi-line developer notes ("You have to call mermaid.initialize…"):
// show only the first line, bounded, since the rest is not actionable for a reader.
function summarizeError(error: unknown): string {
  const text = error instanceof Error ? error.message : '';
  const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? '';
  return firstLine ? firstLine.slice(0, 300) : '図を解析できませんでした。';
}

function reply(message: RenderedReply | ErrorReply | SizeReply): void {
  // The opener is the only legitimate recipient; its origin is the app's own
  // andw-app://bundle origin, but we address it by window reference rather
  // than relying on a string match this frame cannot verify from its own
  // opaque origin.
  window.parent.postMessage(message, '*');
}

// ---- Layout: the diagram is centred in the frame, auto-fitted to its width, and can be zoomed ----
let natural: { w: number; h: number } | null = null;
let fitMode = true;
let zoom = 1;
let scale = 1;
const MIN_FIT = 0.4;

function measureNatural(svg: SVGSVGElement | null): { w: number; h: number } | null {
  if (!svg) return null;
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) return { w: vb.width, h: vb.height };
  const r = svg.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? { w: r.width, h: r.height } : null;
}

function applyScale(): void {
  const svg = root.querySelector('svg');
  if (!svg || !natural) return;
  scale = fitMode ? Math.max(MIN_FIT, Math.min(1, Math.max(1, window.innerWidth - 2) / natural.w)) : zoom;
  svg.setAttribute('width', String(natural.w * scale));
  svg.setAttribute('height', String(natural.h * scale));
  svg.style.maxWidth = 'none';
}

/** Rendered height incl. a small buffer (sub-pixel rounding) and the horizontal scrollbar when the diagram is wider than the frame. */
function measureHeight(): number {
  const scrollbar = document.documentElement.scrollWidth > window.innerWidth + 1 ? 17 : 0;
  return Math.ceil(root.getBoundingClientRect().height) + 4 + scrollbar || 0;
}

function applyZoom(mode: ZoomMode): void {
  if (!natural) return;
  if (mode === 'fit') fitMode = true;
  else {
    if (fitMode) zoom = scale;
    fitMode = false;
    zoom = Math.min(3, Math.max(0.25, mode === 'in' ? zoom * 1.25 : zoom / 1.25));
  }
  applyScale();
  reply({ type: 'size', id: latestRequestId, height: measureHeight() });
}

window.addEventListener('resize', () => {
  if (!natural || !fitMode || !latestRequestId) return;
  applyScale();
  reply({ type: 'size', id: latestRequestId, height: measureHeight() });
});

window.addEventListener('message', (event) => {
  // Identity check, not origin: this frame's own origin is opaque (no
  // allow-same-origin), so `event.origin` is meaningless here. Only accept
  // messages that actually came from the window that embeds us.
  if (event.source !== window.parent) return;
  const raw = event.data as (Partial<RenderRequest> & { mode?: unknown }) | null;
  if (raw && (raw.type as string) === 'zoom' && raw.id === latestRequestId && (raw.mode === 'fit' || raw.mode === 'in' || raw.mode === 'out')) {
    applyZoom(raw.mode);
    return;
  }
  const data = raw as Partial<RenderRequest> | null;
  if (!data || data.type !== 'render' || typeof data.id !== 'string' || typeof data.code !== 'string') return;
  const id = data.id;
  const code = data.code;
  latestRequestId = id;
  if (code.length === 0 || code.length > MAX_SOURCE_LENGTH) {
    reply({ type: 'error', id, message: '図のソースが大きすぎるか空です。' });
    return;
  }
  const scheme = data.theme === 'light' ? 'light' : 'dark';
  // Chrome paints an opaque (white) canvas for an iframe whose colour-scheme differs from its embedder's;
  // matching it keeps the diagram transparent over the app's themed container.
  document.documentElement.style.colorScheme = scheme;
  const forExport = data.forExport === true;
  ensureTheme(scheme, sanitizeMermaidVars(data.vars), forExport);

  const safeId = `m${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  mermaid
    .render(safeId, code)
    .then(({ svg }) => {
      // A newer request arrived while this one was still rendering: never
      // let a slower, stale result overwrite the diagram the user is
      // actually waiting for, and never reply for it (the parent would
      // ignore the mismatched id anyway, but skip the wasted DOM write too).
      if (id !== latestRequestId) return;
      root.innerHTML = svg;
      if (forExport) {
        const el = root.querySelector('svg');
        const nat = measureNatural(el);
        if (!el || !nat) {
          reply({ type: 'error', id, message: '図のサイズを取得できませんでした。' });
          return;
        }
        el.setAttribute('width', String(Math.ceil(nat.w)));
        el.setAttribute('height', String(Math.ceil(nat.h)));
        el.style.maxWidth = '';
        reply({ type: 'rendered', id, height: Math.ceil(nat.h), width: Math.ceil(nat.w), svg: new XMLSerializer().serializeToString(el) });
        return;
      }
      // Measured synchronously: this frame is kept `visibility: hidden` (not
      // display:none) by the parent until it reports a height, and Chromium
      // throttles rAF in iframes it does not consider visible — waiting for
      // a rAF here could stall indefinitely. A small buffer absorbs the
      // sub-pixel rounding that would otherwise show a 1–2px scrollbar.
      natural = measureNatural(root.querySelector('svg'));
      fitMode = true;
      applyScale();
      reply({ type: 'rendered', id, height: measureHeight() });
    })
    .catch((error: unknown) => {
      if (id !== latestRequestId) return;
      root.innerHTML = '';
      reply({ type: 'error', id, message: summarizeError(error) });
    });
});

// Let the parent know this frame is ready to receive render requests.
window.parent.postMessage({ type: 'ready' }, '*');
