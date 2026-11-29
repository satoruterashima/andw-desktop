/**
 * The exported-HTML safety check used by tests/e2e/fonts.spec.ts must really detect what it claims to
 * (positive samples) and must not flag what the specification allows (negative samples). Pure parser, no network, no app.
 * Test-helper regression only: it does not claim anything about product vulnerabilities.
 */
import { describe, expect, it } from 'vitest';
import { findHtmlSafetyViolations } from '../e2e/helpers/html-safety';

const page = (body: string, head = '') => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;

const POSITIVE: [string, string][] = [
  // the three inputs a review found the previous regular expression missed
  ['img src with spaces around =', '<img src = https://example.invalid/a.png>'],
  ['img protocol-relative src', '<img src="//example.invalid/a.png">'],
  ['img srcset', '<img srcset="https://example.invalid/a.png 1x">'],
  // earlier positives
  ['link element', '<link href="https://example.invalid/a.css" rel="stylesheet">'],
  ['LINK upper case', '<LINK rel=stylesheet href=a.css>'],
  ['script element', '<script>alert(1)</script>'],
  ['script src', '<script src=a.js></script>'],
  ['iframe', '<iframe src="a.html"></iframe>'],
  ['object', '<object data="a"></object>'],
  ['embed', '<embed src="a">'],
  ['img src unquoted network', '<img src=https://example.invalid/a.png>'],
  ['style attribute url()', '<p style="background:url(https://example.invalid/a.png)">x</p>'],
  ['style attribute url() protocol-relative', '<p style="background:url(//example.invalid/a.png)">x</p>'],
  ['style element @import', '<style>@import url(a.css);</style>'],
  ['style element url()', '<style>p{background:url("https://example.invalid/a.png")}</style>'],
  // wider coverage
  ['relative file src', '<img src="images/a.png">'],
  ['srcset second candidate', '<img srcset="data:image/png;base64,AAAA 1x, //example.invalid/b.png 2x">'],
  ['whitespace/case obfuscated scheme', '<img src="  \nHTTPS://example.invalid/a.png">'],
  ['javascript: link', '<a href="javascript:alert(1)">x</a>'],
  ['obfuscated javascript: link', '<a href=" jav\tascript:alert(1)">x</a>'],
  ['data:text/html link', '<a href="data:text/html;base64,AAAA">x</a>'],
  ['event handler attribute', '<p onclick="alert(1)">x</p>'],
  ['img onerror', '<img src="data:image/png;base64,AAAA" onerror="x()">'],
  ['meta refresh', '<meta http-equiv="refresh" content="0;url=https://example.invalid/">'],
  ['base element', '<base href="https://example.invalid/">'],
  ['svg use href', '<svg><use href="https://example.invalid/a.svg#x"></use></svg>'],
  ['svg image xlink:href', '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="https://example.invalid/a.png"/></svg>'],
  ['video poster', '<video poster="https://example.invalid/a.png"></video>'],
  ['source src', '<video><source src="https://example.invalid/a.mp4"></video>'],
  ['form action', '<form action="https://example.invalid/post"></form>'],
  ['input type=image', '<input type="image" src="https://example.invalid/a.png">'],
  ['wss reference', '<img src="wss://example.invalid/a">'],
];

const NEGATIVE: [string, string][] = [
  ['plain text and code', '<p>plain <code>a -> b</code></p>'],
  ['in-page anchor', '<a href="#section">in-page</a>'],
  ['external link (click-only, allowed by specification)', '<a href="https://example.invalid/page" rel="noopener">external</a>'],
  ['mailto link', '<a href="mailto:someone@example.invalid">mail</a>'],
  ['look-alike element names', '<linkage>not an element</linkage><scripted-note>x</scripted-note>'],
  ['escaped markup inside code', '<pre><code>&lt;script src="https://example.invalid/a.js"&gt;&lt;/script&gt;\n&lt;img src=https://example.invalid/a.png&gt;</code></pre>'],
  ['inline data image', '<img src="data:image/png;base64,AAAA" alt="x">'],
  ['inline data image srcset', '<img srcset="data:image/png;base64,AAAA 1x, data:image/png;base64,BBBB 2x" alt="x">'],
  ['style without external urls', '<style>body{font-family:"JetBrains Mono NL",Consolas,monospace;background:#fff}p{background:url(#grad)}</style>'],
  ['style attribute with data url', '<p style="background:url(data:image/png;base64,AAAA)">x</p>'],
  ['svg with fragment use', '<svg><defs><g id="x"></g></defs><use href="#x"></use></svg>'],
  ['data-* attributes and aria', '<div data-src="https://example.invalid/a" aria-label="x">x</div>'],
  ['text mentioning onclick=', '<p>write onclick= in prose</p>'],
];

describe('findHtmlSafetyViolations (exported-HTML test helper)', () => {
  it.each(POSITIVE)('detects: %s', (_name, html) => {
    expect(findHtmlSafetyViolations(page(html)), html).not.toEqual([]);
  });
  it.each(NEGATIVE)('does not flag: %s', (_name, html) => {
    expect(findHtmlSafetyViolations(page(html)), html).toEqual([]);
  });
  describe('local asset prefix (the exporter writes <name>_assets/ next to the HTML)', () => {
    const opt = { localAssetPrefix: 'spec_assets/' };
    it.each([
      ['<img src="spec_assets/img-001.png">'],
      ['<img src="spec_assets/diagram-001.svg" srcset="spec_assets/a.png 1x, spec_assets/b.png 2x">'],
    ])('allows own assets: %s', (html) => expect(findHtmlSafetyViolations(page(html), opt)).toEqual([]));
    it.each([
      ['<img src="other_assets/img.png">'],
      ['<img src="spec_assets/../secret.png">'],
      ['<img src="//spec_assets/img.png">'],
      ['<img src="spec_assets/https://example.invalid/a.png">'],
      ['<img src="https://example.invalid/spec_assets/a.png">'],
      ['<img srcset="spec_assets/a.png 1x, https://example.invalid/b.png 2x">'],
    ])('still flags: %s', (html) => expect(findHtmlSafetyViolations(page(html), opt), html).not.toEqual([]));
    it('without the option a relative reference is a violation (default is strict)', () => {
      expect(findHtmlSafetyViolations(page('<img src="spec_assets/img-001.png">'))).not.toEqual([]);
    });
  });
  it('reports a readable reason for each violation', () => {
    const v = findHtmlSafetyViolations(page('<img src = https://example.invalid/a.png><script></script>'));
    expect(v.join(' | ')).toContain('img[src]');
    expect(v).toContain('<script>');
  });
  it('never fetches anything while parsing a hostile page (no network request is made)', () => {
    // jsdom is used with default options: resources are not loaded. A request to a non-routable .invalid host would only be observable
    // as a hang or an error event; the parse must return synchronously with the violations listed.
    const t0 = Date.now();
    const v = findHtmlSafetyViolations(page('<img src=https://example.invalid/a.png><link rel=stylesheet href=https://example.invalid/a.css><script src=https://example.invalid/a.js></script>'));
    expect(v.length).toBeGreaterThanOrEqual(3);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
