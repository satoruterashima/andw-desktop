import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { parseMarkdown, slugify } from '../../src/renderer/markdown/parse';
import { MarkdownView, type LinkHandlers } from '../../src/renderer/markdown/MarkdownView';

const noop: LinkHandlers = { onAnchor() {}, onDocument() {}, onExternal() {}, onBlocked() {}, onFolder() {}, hasFolder: () => false };
const render = (md: string, docPath = 'docs/a.md') => {
  const parsed = parseMarkdown(md);
  return renderToStaticMarkup(
    createElement(MarkdownView, { tree: parsed.tree, docPath, rootId: 'test-root', theme: 'codex-ice-dark', links: noop, definitions: parsed.definitions }),
  );
};

describe('parseMarkdown', () => {
  it('builds an outline with unique Japanese slugs and strips frontmatter', () => {
    const parsed = parseMarkdown('---\na: 1\n---\n# 題名\n## 概要\n### 詳細\n## 概要\n');
    expect(parsed.title).toBe('題名');
    expect(parsed.outline).toEqual([
      { id: '概要', depth: 2, text: '概要' },
      { id: '詳細', depth: 3, text: '詳細' },
      { id: '概要-1', depth: 2, text: '概要' },
    ]);
    expect(slugify('3. 非機能 要件')).toBe('3-非機能-要件');
  });
});

describe('MarkdownView (security)', () => {
  it('never emits raw HTML, scripts or event handlers from the hostile fixture', async () => {
    const md = await fs.readFile(path.resolve(__dirname, '../fixtures/showcase/docs/hostile.md'), 'utf8');
    const html = render(md);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    // Event-handler attributes inside any emitted tag (escaped text inside <code> is fine).
    expect(html).not.toMatch(/<[^>]*\son[a-z]+=/i);
    expect(html).not.toMatch(/href="(javascript|file|data):/i);
    expect(html).not.toContain('example.invalid/tracker.png"');
    expect(html).toContain('この位置のHTMLは安全のため表示していません');
    expect(html).toContain('md-link-blocked');
    // The Mermaid block (which itself contains an `onerror=` / `click … "javascript:"`
    // payload in its source) is never parsed or executed here: it is handed, as an
    // opaque string, to a sandboxed iframe (sandbox="allow-scripts", no
    // allow-same-origin) and never appears as a literal tag/attribute in this document.
    expect(html).toContain('class="md-mermaid"');
    expect(html).toMatch(/<iframe[^>]*\bsandbox="allow-scripts"/);
    expect(html).not.toMatch(/allow-same-origin/);
  });

  it('renders GFM tables, task lists and footnotes', () => {
    const html = render('| a | b |\n|:-:|--:|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n\ntext[^1]\n\n[^1]: note');
    expect(html).toContain('<table>');
    expect(html).toContain('md-align-center');
    expect(html).toContain('md-task is-done');
    expect(html).toContain('id="fn-1"');
  });
});
