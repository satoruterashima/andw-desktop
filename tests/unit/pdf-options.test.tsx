// @vitest-environment jsdom
/** Cover / table of contents / orientation — the pure parts (PrintPage extras, request validation). */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../../src/renderer/markdown/parse';
import { PrintPage, buildStaticHtml, type PrintPageProps } from '../../src/renderer/print/static-html';
import { DEFAULT_PDF_LAYOUT, isLandscape } from '../../src/shared/export';

const MD = '# 題名\n\n本文\n\n## 第一章\n\n### 小節\n\n## 第二章\n';
const props = (md = MD): PrintPageProps => {
  const parsed = parseMarkdown(md);
  return { title: parsed.title ?? 'x', path: 'docs/a.md', updated: '2026/01/02 03:04', tree: parsed.tree, definitions: parsed.definitions, assets: { images: new Map(), diagrams: new Map() } };
};
const render = (p: PrintPageProps) => renderToStaticMarkup(<PrintPage {...p} />);

describe('PDF layout options', () => {
  it('defaults reproduce the plain output: portrait, no cover, no toc', () => {
    expect(DEFAULT_PDF_LAYOUT).toEqual({ orientation: 'portrait', cover: false, toc: false });
    const html = render(props());
    expect(html).toContain('pd-head');
    expect(html).not.toContain('pd-cover');
    expect(html).not.toContain('pd-toc');
    expect(html).not.toContain('pd-landscape');
  });

  it('only an exact "landscape" request is landscape', () => {
    expect(isLandscape('landscape')).toBe(true);
    for (const v of ['portrait', 'LANDSCAPE', true, 1, null, undefined, {}, ['landscape']]) expect(isLandscape(v)).toBe(false);
  });

  it('cover shows only facts that exist and replaces the small source line', () => {
    const p = props();
    const full = render({ ...p, pdf: { orientation: 'portrait', cover: { role: '要件定義', projectName: '案件A' }, toc: null } });
    expect(full).toContain('pd-cover');
    for (const t of ['要件定義', '案件A', 'docs/a.md', '2026/01/02 03:04', '題名']) expect(full).toContain(t);
    expect(full).not.toContain('pd-head');
    const quick = render({ ...p, updated: '', pdf: { orientation: 'portrait', cover: { role: null, projectName: null }, toc: null } });
    expect(quick).not.toContain('文書種別');
    expect(quick).not.toContain('Project');
    expect(quick).not.toContain('更新日時');
    expect(quick).not.toMatch(/作成者|バージョン/);
  });

  it('toc lists the outline with hierarchy and links to real heading ids; an empty outline gives no toc', () => {
    const p = props();
    const parsed = parseMarkdown(MD);
    const html = render({ ...p, pdf: { orientation: 'portrait', cover: null, toc: parsed.outline } });
    expect(parsed.outline.map((o) => o.text)).toEqual(['第一章', '小節', '第二章']);
    expect(html).toContain('pd-toc-l0');
    expect(html).toContain('pd-toc-l1');
    for (const o of parsed.outline) {
      expect(html).toContain(`href="#${o.id}"`);
      expect(html).toContain(`id="${o.id}"`); // the target heading exists in the body
    }
    const empty = render({ ...props('# 題名だけ\n\n本文\n'), pdf: { orientation: 'portrait', cover: null, toc: parseMarkdown('# 題名だけ\n').outline } });
    expect(empty).not.toContain('pd-toc');
  });

  it('landscape adds only the orientation class; the static HTML export never carries cover / toc markup', () => {
    expect(render({ ...props(), pdf: { orientation: 'landscape', cover: null, toc: null } })).toContain('pd-root pd-landscape');
    const html = buildStaticHtml(props());
    expect(html).not.toContain('<section class="pd-cover"');
    expect(html).not.toContain('<nav class="pd-toc"');
    expect(html).not.toContain('pd-root pd-landscape');
  });

  it('idPrefix keeps preview ids unique: headings, in-page links, toc links and footnotes all carry it; no prefix leaves the HTML export unchanged', () => {
    const md = ['# 題', '', '## 目的', '', '[目的へ](#目的) 脚注[^1]', '', '[^1]: 注', ''].join('\n');
    const parsed = parseMarkdown(md);
    const base = { ...props(md), pdf: { orientation: 'portrait' as const, cover: null, toc: parsed.outline } };
    const plain = render(base);
    const prefixed = render({ ...base, idPrefix: 'pdf-' });
    expect(plain).toContain('href="#目的"');
    expect(plain).toContain('id="目的"');
    expect(plain).toContain('id="fn-1"');
    expect(prefixed).toContain('id="pdf-目的"');
    expect(prefixed).toContain('href="#pdf-目的"');
    expect(prefixed).toContain('href="#pdf-fn-1"');
    expect(prefixed).toContain('id="pdf-fn-1"');
    expect(prefixed).not.toContain('id="目的"');
    expect(buildStaticHtml(props(md))).toContain('id="目的"'); // the static HTML never uses a prefix
  });
});
