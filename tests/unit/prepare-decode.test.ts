// @vitest-environment jsdom
/** An image whose bytes cannot be decoded becomes an explicit placeholder + warning (never a silent gap in the PDF / HTML). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMarkdown } from '../../src/renderer/markdown/parse';
import { canDecodeImage, fileAssets, inlineAssets, prepareAssets } from '../../src/renderer/print/prepare';

const GOOD = 'data:image/png;base64,R09PRA==';
const BAD = 'data:image/png;base64,QkFE';

class FakeImage {
  src = '';
  decode(): Promise<void> {
    return this.src === GOOD ? Promise.resolve() : Promise.reject(new DOMException('The source image cannot be decoded.', 'EncodingError'));
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as unknown as { andw?: unknown }).andw;
});

function setup(files: Record<string, string>) {
  vi.stubGlobal('Image', FakeImage);
  (window as unknown as { andw: unknown }).andw = {
    readImage: async (_root: string, p: string) => (p in files ? { ok: true, dataUrl: files[p] } : { ok: false, message: '見つかりません' }),
  };
}

const MD = '# 題\n\n![正常](images/ok.png)\n\n![壊れ](images/broken.png)\n\n![無し](images/none.png)\n';

describe('canDecodeImage', () => {
  it('is true for a decodable image and false when decoding rejects', async () => {
    setup({});
    expect(await canDecodeImage(GOOD)).toBe(true);
    expect(await canDecodeImage(BAD)).toBe(false);
  });
});

describe('prepareAssets: undecodable images', () => {
  it('reports the broken image by path, keeps good images, and still reports a missing file separately', async () => {
    setup({ 'docs/images/ok.png': GOOD, 'docs/images/broken.png': BAD });
    const parsed = parseMarkdown(MD);
    const prepared = await prepareAssets(parsed.tree, 'docs/a.md', 'r', parsed.definitions);
    expect(prepared.images.get('docs/images/ok.png')?.ok).toBe(true);
    expect(prepared.images.get('docs/images/broken.png')?.ok).toBe(false);
    expect(prepared.images.get('docs/images/none.png')?.ok).toBe(false);
    expect(prepared.warnings).toHaveLength(2);
    expect(prepared.warnings.some((w) => w.includes('docs/images/broken.png') && w.includes('壊れている可能性'))).toBe(true);
    expect(prepared.warnings.some((w) => w.includes('docs/images/none.png'))).toBe(true);
  });

  it('the broken image is a placeholder in the PDF form AND is not written to the HTML bundle', async () => {
    setup({ 'docs/images/ok.png': GOOD, 'docs/images/broken.png': BAD });
    const parsed = parseMarkdown(MD);
    const prepared = await prepareAssets(parsed.tree, 'docs/a.md', 'r', parsed.definitions);
    const inline = inlineAssets(prepared);
    expect(inline.images.get('docs/images/broken.png')?.ok).toBe(false);
    expect(inline.images.get('docs/images/ok.png')?.ok).toBe(true);
    const files = fileAssets(prepared);
    expect(files.images.map((i) => i.path)).toEqual(['docs/images/ok.png']);
  });

  it('all-good documents produce no warnings (no regression for normal images)', async () => {
    setup({ 'docs/images/ok.png': GOOD, 'docs/images/broken.png': GOOD, 'docs/images/none.png': GOOD });
    const parsed = parseMarkdown(MD);
    const prepared = await prepareAssets(parsed.tree, 'docs/a.md', 'r', parsed.definitions);
    expect(prepared.warnings).toEqual([]);
  });
});
