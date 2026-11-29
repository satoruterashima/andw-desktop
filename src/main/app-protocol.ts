/**
 * Serves the renderer bundle from `andw-app://bundle/…` instead of file://,
 * so a strict CSP header can be attached and only files from dist/renderer are reachable.
 */
import { net, protocol } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isInsideRoot } from './safe-fs';

export const APP_SCHEME = 'andw-app';
export const APP_ORIGIN = `${APP_SCHEME}://bundle`;
export const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  // Allows embedding only the Mermaid sandbox page from this same origin
  // (see MERMAID_SANDBOX_CSP below); no other frame is ever embedded.
  "frame-src 'self'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * CSP for the Mermaid rendering sandbox page only. It is loaded exclusively
 * inside an `<iframe sandbox="allow-scripts">` (no `allow-same-origin`), so
 * the frame has an opaque origin, no access to the parent DOM/storage, and
 * no Node/Electron APIs. `style-src 'unsafe-inline'` is required because
 * Mermaid injects a generated <style> tag into its SVG output; that cannot
 * be used to reach anything outside this isolated, scriptless-beyond-Mermaid
 * frame (docs/14_ADR.md ADR-019).
 */
export const MERMAID_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  `frame-ancestors ${APP_ORIGIN}`,
].join('; ');

const MERMAID_SANDBOX_PREFIX = 'mermaid-sandbox/';

/** Must be called before `app.whenReady()`. */
export function registerAppSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    // supportFetchAPI + corsEnabled are required for the Mermaid sandbox: that
    // iframe has sandbox="allow-scripts" with no allow-same-origin, so it has
    // an opaque ("null") origin, and Chromium requires CORS for any module
    // script / dynamic import() fetched from an opaque origin — even same
    // scheme. We only ever serve our own static, read-only bundle here, so
    // the broadened `Access-Control-Allow-Origin: *` below (matched by the
    // opaque origin) carries no additional exposure.
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: false } },
  ]);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff', // bundled BIZ UDPGothic subset
  '.ttf': 'font/ttf', // bundled JetBrains Mono NL
};

export function handleAppProtocol(rendererDir: string): void {
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'bundle' || request.method !== 'GET') return new Response('Not found', { status: 404 });
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const target = path.join(rendererDir, ...relative.split('/'));
    if (!isInsideRoot(rendererDir, target) || target === rendererDir) return new Response('Not found', { status: 404 });
    const mime = MIME[path.extname(target).toLowerCase()];
    if (!mime) return new Response('Not found', { status: 404 });
    const csp = relative.startsWith(MERMAID_SANDBOX_PREFIX) ? MERMAID_SANDBOX_CSP : CONTENT_SECURITY_POLICY;
    try {
      const upstream = await net.fetch(pathToFileURL(target).toString());
      if (!upstream.ok) return new Response('Not found', { status: 404 });
      return new Response(upstream.body, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Security-Policy': csp,
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Referrer-Policy': 'no-referrer',
          // Needed so the opaque-origin Mermaid sandbox iframe can load its own
          // module scripts (see registerAppSchemePrivileges above).
          'Access-Control-Allow-Origin': '*',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}
