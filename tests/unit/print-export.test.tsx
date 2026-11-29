// @vitest-environment jsdom
/**
 * The pure parts of PDF / static HTML export — the document view, the HTML builder, SVG validation,
 * asset-token resolution, file naming and the bundle writer (real files in a temp dir).
 */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { parseMarkdown } from '../../src/renderer/markdown/parse';
import { PrintDocument, type PrintAssets } from '../../src/renderer/print/PrintDocument';
import { buildStaticHtml } from '../../src/renderer/print/static-html';
import { collectAssetRefs, fileAssets, inlineAssets, type Prepared } from '../../src/renderer/print/prepare';
import { EXPORT_ASSETS_TOKEN, exportBaseName, resolveAssetTokens, validateDiagramSvg } from '../../src/shared/export';
import { planHtmlExport, writeHtmlBundle, assetsDirFor, assertSafeFileTarget, pathExists, UnsafeTargetError } from '../../src/main/export-fs';

const SAMPLE_SVG = readFileSync(path.resolve(import.meta.dirname, '../fixtures/mermaid-export-sample.svg'), 'utf8');
const tmp = mkdtempSync(path.join(tmpdir(), 'andw-export-unit-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MD = [
  '# 表示仕様',
  '',
  '本文 [内部](#sec) [外部](https://example.com/a) [javascript](javascript:alert(1)) [他文書](other.md)',
  '',
  '## sec',
  '',
  '| a | b |',
  '|---|--:|',
  '| 1 | 2 |',
  '',
  '```ts',
  'const x = "<script>alert(1)</script>";',
  '```',
  '',
  '```mermaid',
  'flowchart TD',
  '  A --> B',
  '```',
  '',
  '![図](images/p.png) ![外部](https://example.invalid/t.png)',
  '',
  '<script>alert(1)</script>',
  '',
  '- [x] done',
  '- [ ] todo',
  '',
  'note[^1]',
  '',
  '[^1]: 脚注です',
].join('\n');

function prepared(): Prepared {
  const parsed = parseMarkdown(MD);
  const refs = collectAssetRefs(parsed.tree, 'docs/a.md', parsed.definitions);
  return {
    images: new Map([['docs/images/p.png', { ok: true, dataUrl: 'data:image/png;base64,iVBORw0KGgo=', ext: 'png' }]]),
    diagrams: new Map(refs.diagrams.map((d) => [d.offset, { ok: true, svg: validateDiagramSvg(SAMPLE_SVG)!, width: 360, height: 422, code: d.code }])),
    warnings: [],
  };
}

describe('collectAssetRefs', () => {
  it('finds local images (not external) and mermaid blocks', () => {
    const parsed = parseMarkdown(MD);
    const refs = collectAssetRefs(parsed.tree, 'docs/a.md', parsed.definitions);
    expect(refs.images).toEqual(['docs/images/p.png']);
    expect(refs.diagrams).toHaveLength(1);
    expect(refs.diagrams[0]!.code).toContain('A --> B');
  });
});

describe('PrintDocument', () => {
  const parsed = parseMarkdown(MD);
  const assets: PrintAssets = inlineAssets(prepared());
  const html = renderToStaticMarkup(<PrintDocument tree={parsed.tree} docPath="docs/a.md" definitions={parsed.definitions} assets={assets} />);

  it('renders headings (with ids), table, code, task list, footnote from the same tree', () => {
    expect(html).toContain('<h1 id="表示仕様">');
    expect(html).toContain('<h2 id="sec">');
    expect(html).toContain('<table class="pd-table">');
    expect(html).toContain('pd-align-right');
    expect(html).toContain('☑');
    expect(html).toContain('☐');
    expect(html).toContain('脚注です');
    expect(html).toContain('<a href="#sec">内部</a>');
  });

  it('escapes code and never emits raw HTML, scripts or dangerous links', () => {
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;'); // inside the code block, escaped
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain('javascript:');
    expect(html).not.toMatch(/href="https?:/);
    expect(html).toContain('（https://example.com/a）'); // external: text + address, no link
    expect(html).toContain('この位置のHTMLは安全のため出力していません');
  });

  it('shows missing / external images and failed diagrams visibly instead of dropping them', () => {
    expect(html).toContain('画像を出力しませんでした：外部');
    const failed = renderToStaticMarkup(
      <PrintDocument tree={parsed.tree} docPath="docs/a.md" definitions={parsed.definitions} assets={{ images: new Map(), diagrams: new Map([[parsed.tree.children.find((n) => n.type === 'code' && n.lang === 'mermaid')!.position!.start.offset!, { ok: false, reason: 'テスト失敗' }]]) }} />,
    );
    expect(failed).toContain('図を出力できませんでした：テスト失敗');
    expect(failed).toContain('A --&gt; B'); // the source is shown
    expect(failed).toContain('画像を出力できませんでした：図');
  });
});

describe('static HTML', () => {
  const parsed = parseMarkdown(MD);
  const built = fileAssets(prepared());
  const html = buildStaticHtml({ title: '表示仕様 <&>', path: 'docs/a.md', updated: '2026/05/01 10:00', tree: parsed.tree, definitions: parsed.definitions, assets: built.assets });

  it('is a self-contained, script-free document with a restrictive CSP', () => {
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<title>表示仕様 &lt;&amp;&gt;</title>');
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).toContain('.pd-root'); // CSS inlined
  });

  it('references assets only through the token in src attributes', () => {
    expect(built.images).toEqual([{ name: 'img-001.png', path: 'docs/images/p.png' }]);
    expect(built.diagrams).toHaveLength(1);
    expect(html).toContain(`src="${EXPORT_ASSETS_TOKEN}/img-001.png"`);
    expect(html).toContain(`src="${EXPORT_ASSETS_TOKEN}/diagram-001.svg"`);
    const resolved = resolveAssetTokens(html, '表示 仕様_assets');
    expect(resolved).not.toContain(EXPORT_ASSETS_TOKEN);
    expect(resolved).toContain('src="%E8%A1%A8%E7%A4%BA%20%E4%BB%95%E6%A7%98_assets/img-001.png"');
  });
});

describe('validateDiagramSvg', () => {
  it('accepts real Mermaid output and is idempotent', () => {
    const once = validateDiagramSvg(SAMPLE_SVG);
    expect(once).toMatch(/^<\?xml/);
    expect(validateDiagramSvg(once)).toBe(once);
  });
  it.each([
    ['script', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ['event handler', '<svg xmlns="http://www.w3.org/2000/svg"><rect onload="x()" width="1" height="1"/></svg>'],
    ['external href', '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://e.com/a.png"/></svg>'],
    ['local href', '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///C:/x.png"/></svg>'],
    ['css url', '<svg xmlns="http://www.w3.org/2000/svg"><style>a{background:url(https://e.com/a.png)}</style></svg>'],
    ['javascript:', '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect/></a></svg>'],
    ['entity', '<svg xmlns="http://www.w3.org/2000/svg"><!ENTITY x "y"></svg>'],
    ['not svg', '<html></html>'],
  ])('rejects %s', (_n, svg) => {
    expect(validateDiagramSvg(svg)).toBeNull();
  });
  // Label text is not a reference.
  it.each([
    ['url(https://…) in a label', '<svg xmlns="http://www.w3.org/2000/svg"><text><tspan>url(https://example.com)</tspan></text></svg>'],
    ['URL(input) in a label', '<svg xmlns="http://www.w3.org/2000/svg"><text><tspan>URL(input) と url(x)</tspan></text></svg>'],
    ['on=1 / javascript: words in a label', '<svg xmlns="http://www.w3.org/2000/svg"><text>turn online=1 and javascript:void(0) href="x"</text></svg>'],
  ])('accepts %s', (_n, svg) => {
    expect(validateDiagramSvg(svg)).not.toBeNull();
  });
  it('accepts label text that mentions url(...) in a real Mermaid output', () => {
    const withText = SAMPLE_SVG.replace(/<\/svg>\s*$/, '<text>url(https://example.com) / URL(input)</text></svg>');
    expect(withText).not.toBe(SAMPLE_SVG);
    expect(validateDiagramSvg(withText)).not.toBeNull();
  });
  it.each([
    ['url() in a presentation attribute', '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://e.com/a.svg#x)"/></svg>'],
    ['url() in style=""', '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:URL( \'https://e.com/a\')"/></svg>'],
    ['url() hidden behind a > inside an attribute value', '<svg xmlns="http://www.w3.org/2000/svg"><rect title="a>b" fill="url(https://e.com/a)"/></svg>'],
    ['@import in <style>', '<svg xmlns="http://www.w3.org/2000/svg"><style>@import "https://e.com/a.css";</style></svg>'],
    ['url() in <style> CDATA', '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[a{fill:url(//e.com/a)}]]></style></svg>'],
    ['event handler with > in an earlier attribute', '<svg xmlns="http://www.w3.org/2000/svg"><rect title="x>y" onclick="alert(1)"/></svg>'],
    ['javascript: in href', '<svg xmlns="http://www.w3.org/2000/svg"><a xlink:href="JavaScript:alert(1)"><rect/></a></svg>'],
    ['external xlink:href', '<svg xmlns="http://www.w3.org/2000/svg"><use xlink:href="https://e.com/a.svg#x"/></svg>'],
    ['unterminated tag', '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://e.com/a)</svg>'],
    ['foreign element', '<svg xmlns="http://www.w3.org/2000/svg"><iframe src="https://e.com"/></svg>'],
  ])('still rejects %s', (_n, svg) => {
    expect(validateDiagramSvg(svg)).toBeNull();
  });
  it('allows fragment references and quoted url(#id)', () => {
    expect(validateDiagramSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs><marker id="m"/></defs><path marker-end="url(#m)" style="fill:url(\'#m\')"/><use href="#m"/></svg>')).not.toBeNull();
  });
});

describe('exportBaseName', () => {
  it.each([
    ['要件定義書', '要件定義書'],
    ['a/b:c*d?"e<f>g|h', 'a_b_c_d__e_f_g_h'],
    ['  ..hidden.. ', 'hidden'],
    ['CON', 'document'],
    ['', 'document'],
  ])('%s -> %s', (input, expected) => {
    expect(exportBaseName(input)).toBe(expected);
  });
  it('limits the length', () => {
    expect(exportBaseName('あ'.repeat(300)).length).toBeLessThanOrEqual(80);
  });
});

describe('planHtmlExport / writeHtmlBundle', () => {
  const root = path.join(tmp, 'root');
  mkdirSync(path.join(root, 'docs', 'images'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'images', 'p.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const svg = validateDiagramSvg(SAMPLE_SVG)!;
  const base = { suggestedName: 'x', rootId: 'r', html: `<!doctype html><img src="${EXPORT_ASSETS_TOKEN}/img-001.png"><img src="${EXPORT_ASSETS_TOKEN}/diagram-001.svg">`, images: [{ name: 'img-001.png', path: 'docs/images/p.png' }], diagrams: [{ name: 'diagram-001.svg', svg }] };

  it('rejects bad names, scripts and unsafe svg', () => {
    expect(planHtmlExport({ ...base, images: [{ name: '../x.png', path: 'a.png' }] }).ok).toBe(false);
    expect(planHtmlExport({ ...base, html: '<script>1</script>' }).ok).toBe(false);
    expect(planHtmlExport({ ...base, diagrams: [{ name: 'diagram-001.svg', svg: '<svg><script/></svg>' }] }).ok).toBe(false);
    expect(planHtmlExport(null).ok).toBe(false);
    expect(planHtmlExport(base).ok).toBe(true);
  });

  it('writes html + <name>_assets next to the chosen path, and leaves other files alone', async () => {
    const target = path.join(tmp, 'out', 'My Doc.html');
    mkdirSync(path.dirname(target), { recursive: true });
    const plan = planHtmlExport(base);
    if (!plan.ok) throw new Error(plan.message);
    const dir = assetsDirFor(target);
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'mine.txt'), 'MINE');
    const res = await writeHtmlBundle(root, target, base, plan);
    expect(res.assets).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(['diagram-001.svg', 'img-001.png', 'mine.txt']);
    expect(readFileSync(path.join(dir, 'mine.txt'), 'utf8')).toBe('MINE');
    const html = readFileSync(target, 'utf8');
    expect(html).toContain('src="My%20Doc_assets/img-001.png"');
    expect(html).not.toContain(EXPORT_ASSETS_TOKEN);
    expect(readFileSync(path.join(dir, 'diagram-001.svg'), 'utf8')).toMatch(/^<\?xml/);
  });

  it('writes nothing when an image cannot be read (outside the root / missing)', async () => {
    const target = path.join(tmp, 'out2', 'x.html');
    mkdirSync(path.dirname(target), { recursive: true });
    const req = { ...base, images: [{ name: 'img-001.png', path: '../outside.png' }] };
    const plan = planHtmlExport(req);
    if (!plan.ok) throw new Error(plan.message);
    await expect(writeHtmlBundle(root, target, req, plan)).rejects.toThrow();
    expect(existsSync(target)).toBe(false);
    expect(existsSync(assetsDirFor(target))).toBe(false);
  });
});

describe('export target protection (symlink / junction / special files)', () => {
  const root = path.join(tmp, 'prot-root');
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'p.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const svg = validateDiagramSvg(SAMPLE_SVG)!;
  const req = { suggestedName: 'x', rootId: 'r', html: `<!doctype html><img src="${EXPORT_ASSETS_TOKEN}/img-001.png"><img src="${EXPORT_ASSETS_TOKEN}/diagram-001.svg">`, images: [{ name: 'img-001.png', path: 'docs/p.png' }], diagrams: [{ name: 'diagram-001.svg', svg }] };
  const plan = (() => { const p = planHtmlExport(req); if (!p.ok) throw new Error(p.message); return p; })();
  /** Some Windows setups cannot create file symlinks without privileges: report instead of passing silently. */
  const tryLink = (fn: () => void): boolean => { try { fn(); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EPERM') return false; throw e; } };

  it('refuses an assets folder that is a directory junction / symlink and writes nothing through it', async () => {
    const out = path.join(tmp, 'p1'); const victim = path.join(tmp, 'p1-victim');
    mkdirSync(out, { recursive: true }); mkdirSync(victim);
    const target = path.join(out, 'doc.html');
    symlinkSync(victim, assetsDirFor(target), 'junction');
    await expect(writeHtmlBundle(root, target, req, plan)).rejects.toBeInstanceOf(UnsafeTargetError);
    expect(readdirSync(victim)).toEqual([]);
    expect(existsSync(target)).toBe(false);
  });

  it('refuses an existing asset file that is a symlink (victim file unchanged)', async () => {
    const out = path.join(tmp, 'p2'); mkdirSync(out, { recursive: true });
    const target = path.join(out, 'doc.html'); const dir = assetsDirFor(target); mkdirSync(dir);
    const victim = path.join(tmp, 'p2-victim.txt'); writeFileSync(victim, 'ORIGINAL');
    if (!tryLink(() => symlinkSync(victim, path.join(dir, 'img-001.png'), 'file'))) return console.warn('file symlink not permitted here: skipped');
    await expect(writeHtmlBundle(root, target, req, plan)).rejects.toBeInstanceOf(UnsafeTargetError);
    expect(readFileSync(victim, 'utf8')).toBe('ORIGINAL');
    expect(existsSync(target)).toBe(false);
    expect(existsSync(path.join(dir, 'diagram-001.svg'))).toBe(false); // nothing else was written either
  });

  it('refuses an html target that is a symlink, a directory, or hard-linked', async () => {
    const out = path.join(tmp, 'p3'); mkdirSync(out, { recursive: true });
    const victim = path.join(tmp, 'p3-victim.txt'); writeFileSync(victim, 'ORIGINAL');
    const asDir = path.join(out, 'dir.html'); mkdirSync(asDir);
    await expect(assertSafeFileTarget(asDir)).rejects.toBeInstanceOf(UnsafeTargetError);
    const hard = path.join(out, 'hard.html');
    if (tryLink(() => linkSync(victim, hard))) { await expect(assertSafeFileTarget(hard)).rejects.toBeInstanceOf(UnsafeTargetError); expect(readFileSync(victim, 'utf8')).toBe('ORIGINAL'); }
    const sym = path.join(out, 'sym.html');
    if (tryLink(() => symlinkSync(victim, sym, 'file'))) {
      await expect(assertSafeFileTarget(sym)).rejects.toBeInstanceOf(UnsafeTargetError);
      await expect(writeHtmlBundle(root, sym, req, plan)).rejects.toBeInstanceOf(UnsafeTargetError);
      expect(readFileSync(victim, 'utf8')).toBe('ORIGINAL');
    }
  });

  it('a dangling symlink counts as existing (so it is never silently created through)', async () => {
    const out = path.join(tmp, 'p4'); mkdirSync(out, { recursive: true });
    const dangling = path.join(out, 'd.html');
    if (!tryLink(() => symlinkSync(path.join(tmp, 'nowhere.txt'), dangling, 'file'))) return console.warn('file symlink not permitted here: skipped');
    expect(await pathExists(dangling)).toBe(true);
    await expect(assertSafeFileTarget(dangling)).rejects.toBeInstanceOf(UnsafeTargetError);
    expect(existsSync(path.join(tmp, 'nowhere.txt'))).toBe(false);
  });

  it('normal case: a plain existing file and a plain existing assets folder are still overwritten (after the caller confirmed)', async () => {
    const out = path.join(tmp, 'p5'); mkdirSync(out, { recursive: true });
    const target = path.join(out, 'doc.html'); const dir = assetsDirFor(target); mkdirSync(dir);
    writeFileSync(target, 'OLD'); writeFileSync(path.join(dir, 'img-001.png'), 'OLD'); writeFileSync(path.join(dir, 'keep.txt'), 'KEEP');
    await assertSafeFileTarget(target);
    const res = await writeHtmlBundle(root, target, req, plan);
    expect(res.assets).toBe(2);
    expect(readFileSync(target, 'utf8')).toContain('<!doctype html>');
    expect(readFileSync(path.join(dir, 'keep.txt'), 'utf8')).toBe('KEEP');
    expect(readFileSync(path.join(dir, 'img-001.png')).length).toBe(8);
  });
});
