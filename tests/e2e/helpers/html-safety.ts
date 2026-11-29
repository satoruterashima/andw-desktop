/**
 * Static safety check for an exported (standalone) HTML document — test helper only, not product code.
 *
 * It parses the HTML with jsdom (already a devDependency). jsdom is used as a pure parser: no scripts run and NO resource is fetched
 * (default JSDOM options: resources not loaded, runScripts off), so checking a hostile sample never causes a network request.
 *
 * SCOPE (what is claimed — and what is not):
 *  - Forbidden: elements that load/execute/embed (script, iframe, frame, frameset, object, embed, applet, link, base, meta refresh),
 *    any `on*` event-handler attribute, and any automatically-fetched resource reference (img/source/video/audio/track/input[type=image]
 *    `src`, `srcset`, `poster`, `data`, `background`, svg `<use>`/`<image>` `href`/`xlink:href`, `form action`/`formaction`, `ping`) that is not
 *    an inline `data:image/…` image or a same-document `#fragment`. Network (`http:`, `https:`, `ftp:`, `ws:`, `wss:`), protocol-relative
 *    (`//host`), `javascript:`/`vbscript:` and relative file references all count as violations. `<style>` text and `style=` attributes must not
 *    contain `@import` or a `url(...)` that is not `data:` / `#fragment`.
 *  - Allowed by specification: ordinary links `<a href>` / `<area href>` to external sites (click-only, nothing is loaded automatically) — except
 *    `javascript:` / `vbscript:` / `data:` URLs, which are violations. Text that merely *looks* like markup (escaped, inside <code>) is not markup.
 *  - NOT claimed: this is a regression test for the current exporter, not a proof that arbitrary HTML is safe (no sanitiser audit, no CSP check,
 *    no browser-quirk coverage). It does not assert that the product has a vulnerability either.
 */
import { JSDOM } from 'jsdom';

const FORBIDDEN_ELEMENTS = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'base']);
const FETCHING_ATTRS = ['src', 'srcset', 'poster', 'data', 'background', 'action', 'formaction', 'ping', 'xlink:href'];
const NAVIGATION_ELEMENTS = new Set(['a', 'area']);

const normalize = (v: string): string => v.replace(/[\u0000- \u007f]+/g, '').toLowerCase();
/** `#fragment` and inline `data:image/…` are the only values an auto-fetched attribute may hold. */
const isInlineOrFragment = (value: string): boolean => {
  const n = normalize(value);
  return n === '' || n.startsWith('#') || /^data:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)[;,]/.test(n);
};
/** srcset candidates per the HTML parsing rules: a URL is a run of non-space characters (a `data:` URL may itself contain commas); a trailing comma ends the candidate; otherwise a descriptor follows up to the next comma. */
const srcsetUrls = (value: string): string[] => {
  const urls: string[] = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i]!)) i++;
    if (i >= value.length) break;
    let j = i;
    while (j < value.length && !/\s/.test(value[j]!)) j++;
    let url = value.slice(i, j);
    i = j;
    if (url.endsWith(',')) url = url.replace(/,+$/, '');
    else while (i < value.length && value[i] !== ',') i++; // descriptor (e.g. "2x", "100w")
    if (url) urls.push(url);
  }
  return urls;
};
const cssViolations = (css: string): string[] => {
  const out: string[] = [];
  if (/@import/i.test(css)) out.push('@import');
  for (const m of css.matchAll(/url\(\s*(["']?)([^)"']*)\1\s*\)/gi)) if (!isInlineOrFragment(m[2] ?? '')) out.push(`css url(${(m[2] ?? '').slice(0, 40)})`);
  return out;
};

export interface HtmlSafetyOptions {
  /** The exporter writes images next to the HTML in `<name>_assets/`. References that start with exactly this prefix (no `..`, no scheme, not protocol-relative) are local files, not network loads. */
  localAssetPrefix?: string;
}

export function findHtmlSafetyViolations(html: string, options: HtmlSafetyOptions = {}): string[] {
  const dom = new JSDOM(html); // no resources, no scripts
  const doc = dom.window.document;
  const found: string[] = [];
  const prefix = options.localAssetPrefix ? options.localAssetPrefix.toLowerCase() : null;
  const allowed = (value: string): boolean => isInlineOrFragment(value) || (prefix !== null && value.trim().toLowerCase().startsWith(prefix) && !/\.\.|[:\\]/.test(value.trim().slice(prefix.length)) && !value.trim().startsWith('//'));
  for (const el of Array.from(doc.querySelectorAll('*')) as Element[]) {
    const tag = el.localName.toLowerCase();
    if (FORBIDDEN_ELEMENTS.has(tag)) found.push(`<${tag}>`);
    if (tag === 'meta' && /refresh/i.test(el.getAttribute('http-equiv') ?? '')) found.push('<meta http-equiv=refresh>');
    if (tag === 'style') for (const v of cssViolations(el.textContent ?? '')) found.push(`<style> ${v}`);
    for (const rawName of el.getAttributeNames()) {
      const attr = { value: el.getAttribute(rawName) ?? '' };
      const name = rawName.toLowerCase();
      if (name.startsWith('on')) found.push(`${tag}[${name}]`);
      if (name === 'style') for (const v of cssViolations(attr.value)) found.push(`${tag}[style] ${v}`);
      if (name === 'srcset') {
        for (const u of srcsetUrls(attr.value)) if (!allowed(u)) found.push(`${tag}[srcset] ${u.slice(0, 40)}`);
        continue;
      }
      if (FETCHING_ATTRS.includes(name) && !allowed(attr.value)) found.push(`${tag}[${name}] ${attr.value.slice(0, 40)}`);
      if (name === 'href' || name === 'xlink:href') {
        const n = normalize(attr.value);
        if (NAVIGATION_ELEMENTS.has(tag)) {
          if (/^(?:javascript|vbscript|data):/.test(n)) found.push(`${tag}[href] ${n.slice(0, 20)}`); // click-only links to http(s) are allowed
        } else if (!allowed(attr.value)) found.push(`${tag}[${name}] ${attr.value.slice(0, 40)}`); // svg <use>/<image>, etc.
      }
    }
  }
  return found;
}
