/**
 * Overwriting an existing HTML bundle is all-or-nothing. Real files in a temp dir; failures are injected through the
 * BundleFs seam (write error, locked file on rename, rollback that also fails) and by a real unreadable image.
 */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { EXPORT_ASSETS_TOKEN, validateDiagramSvg } from '../../src/shared/export';
import { assetsDirFor, planHtmlExport, writeHtmlBundle, type BundleFs } from '../../src/main/export-fs';

const SVG = validateDiagramSvg('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg>')!;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const tmp = mkdtempSync(path.join(tmpdir(), 'andw-export-atomic-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const root = path.join(tmp, 'root');
mkdirSync(path.join(root, 'docs'), { recursive: true });
writeFileSync(path.join(root, 'docs', 'p.png'), PNG);

const req = (html: string) => ({
  suggestedName: 'x',
  rootId: 'r',
  html: `<!doctype html><p>${html}</p><img src="${EXPORT_ASSETS_TOKEN}/img-001.png"><img src="${EXPORT_ASSETS_TOKEN}/diagram-001.svg">`,
  images: [{ name: 'img-001.png', path: 'docs/p.png' }],
  diagrams: [{ name: 'diagram-001.svg', svg: SVG }],
});
const planOf = (r: ReturnType<typeof req>) => {
  const p = planHtmlExport(r);
  if (!p.ok) throw new Error(p.message);
  return p;
};
const real: BundleFs = {
  writeFile: (p, d) => fsp.writeFile(p, d, { flag: 'wx' }),
  rename: (a, b) => fsp.rename(a, b),
  rm: (p) => fsp.rm(p, { force: true }),
  mkdir: async (p) => void (await fsp.mkdir(p, { recursive: true })),
  rmdir: (p) => fsp.rmdir(p),
  readdir: (p) => fsp.readdir(p),
};
const failing = (match: (op: string, ...args: string[]) => boolean, code = 'EBUSY'): BundleFs => {
  const wrap = <K extends keyof BundleFs>(op: K): BundleFs[K] =>
    (async (...args: string[]) => {
      if (match(op, ...args)) throw Object.assign(new Error('injected'), { code });
      return (real[op] as (...a: string[]) => Promise<unknown>)(...args);
    }) as BundleFs[K];
  return { writeFile: wrap('writeFile') as BundleFs['writeFile'], rename: wrap('rename'), rm: wrap('rm'), mkdir: wrap('mkdir'), rmdir: wrap('rmdir'), readdir: wrap('readdir') };
};

/** An existing, valid bundle ("OLD") to be overwritten. */
function existing(name: string): { target: string; dir: string; snapshot: () => Record<string, string> } {
  const target = path.join(tmp, name, 'doc.html');
  const dir = assetsDirFor(target);
  mkdirSync(dir, { recursive: true });
  writeFileSync(target, 'OLD-HTML');
  writeFileSync(path.join(dir, 'img-001.png'), 'OLD-IMG');
  writeFileSync(path.join(dir, 'diagram-001.svg'), 'OLD-SVG');
  writeFileSync(path.join(dir, 'mine.txt'), 'MINE'); // unrelated file in the assets folder
  const snapshot = () => {
    const out: Record<string, string> = {};
    for (const f of readdirSync(path.dirname(target))) if (f.endsWith('.html')) out[f] = readFileSync(path.join(path.dirname(target), f), 'utf8');
    for (const f of readdirSync(dir)) out[`${path.basename(dir)}/${f}`] = readFileSync(path.join(dir, f), 'utf8');
    return out;
  };
  return { target, dir, snapshot };
}

describe('writeHtmlBundle: all-or-nothing overwrite', () => {
  it('success replaces the HTML and every asset, keeps unrelated files, and leaves no temporary / backup files', async () => {
    const e = existing('ok');
    const r = req('NEW');
    await writeHtmlBundle(root, e.target, r, planOf(r));
    const snap = e.snapshot();
    expect(snap['doc.html']).toContain('NEW');
    expect(readFileSync(path.join(e.dir, 'img-001.png'))).toEqual(PNG);
    expect(snap['doc_assets/diagram-001.svg']).toMatch(/^<\?xml/);
    expect(snap['doc_assets/mine.txt']).toBe('MINE');
    expect(Object.keys(snap).filter((k) => /\.andw-(new|old)-/.test(k))).toEqual([]);
  });

  it('a new bundle in a fresh place is created normally', async () => {
    const target = path.join(tmp, 'fresh', 'doc.html');
    mkdirSync(path.dirname(target), { recursive: true });
    const r = req('FRESH');
    await writeHtmlBundle(root, target, r, planOf(r));
    expect(readFileSync(target, 'utf8')).toContain('FRESH');
    expect(readdirSync(assetsDirFor(target)).sort()).toEqual(['diagram-001.svg', 'img-001.png']);
  });

  it.each([
    ['staging write of the last asset fails (disk full)', (op: string, a: string) => op === 'writeFile' && a.includes('diagram-001.svg.andw-new-'), 'ENOSPC'],
    ['staging write of the HTML fails', (op: string, a: string) => op === 'writeFile' && a.includes('doc.html.andw-new-'), 'EACCES'],
  ])('%s → the previous bundle is untouched and no temporary files remain', async (_n, match, code) => {
    const e = existing(`stage-${code}-${Math.random().toString(36).slice(2, 6)}`);
    const before = e.snapshot();
    const r = req('NEW');
    await expect(writeHtmlBundle(root, e.target, r, planOf(r), failing((op, a = '') => match(op, a), code))).rejects.toThrow(/既存の出力は変更していません/);
    expect(e.snapshot()).toEqual(before);
  });

  it.each([
    ['the HTML (last) is locked: rename onto it fails', (op: string, a: string) => op === 'rename' && a.endsWith('doc.html')],
    ['the second asset is locked', (op: string, a: string) => op === 'rename' && a.endsWith('diagram-001.svg')],
    ['moving the new HTML into place fails after its backup was made', (op: string, a: string) => op === 'rename' && a.includes('doc.html.andw-new-')],
  ])('%s → rolled back to the exact previous bundle', async (_n, match) => {
    const e = existing(`commit-${Math.random().toString(36).slice(2, 8)}`);
    const before = e.snapshot();
    const r = req('NEW');
    await expect(writeHtmlBundle(root, e.target, r, planOf(r), failing((op, a = '') => (match as (o: string, a: string) => boolean)(op, a)))).rejects.toThrow(/元の状態に戻しました/);
    expect(e.snapshot()).toEqual(before);
  });

  it('rollback that itself fails names the backup files that still hold the previous version', async () => {
    const e = existing('stuck');
    const r = req('NEW');
    // The HTML cannot be moved into place AND the first asset's backup cannot be restored.
    const ops = failing((op, a = '') => (op === 'rename' && a.includes('doc.html.andw-new-')) || (op === 'rename' && a.includes('img-001.png.andw-old-')));
    const err = await writeHtmlBundle(root, e.target, r, planOf(r), ops).catch((x: Error) => x);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/復旧も一部できませんでした/);
    expect((err as Error).message).toMatch(/img-001\.png\.andw-old-[0-9a-f]{8}/);
    const leftover = readdirSync(e.dir).find((f) => f.startsWith('img-001.png.andw-old-'));
    expect(leftover).toBeTruthy();
    expect(readFileSync(path.join(e.dir, leftover!), 'utf8')).toBe('OLD-IMG'); // the previous version is recoverable
    expect(readFileSync(e.target, 'utf8')).toBe('OLD-HTML');
  });

  it('a new export that fails leaves neither files nor a freshly created assets folder', async () => {
    const target = path.join(tmp, 'newfail', 'doc.html');
    mkdirSync(path.dirname(target), { recursive: true });
    const r = req('NEW');
    await expect(writeHtmlBundle(root, target, r, planOf(r), failing((op, a = '') => op === 'rename' && a.includes('doc.html.andw-new-')))).rejects.toThrow();
    expect(existsSync(target)).toBe(false);
    expect(existsSync(assetsDirFor(target))).toBe(false);
    expect(readdirSync(path.dirname(target))).toEqual([]);
  });

  it('an unreadable image fails before anything is written (existing bundle intact)', async () => {
    const e = existing('badimg');
    const before = e.snapshot();
    const r = { ...req('NEW'), images: [{ name: 'img-001.png', path: 'docs/missing.png' }] };
    await expect(writeHtmlBundle(root, e.target, r, planOf(r))).rejects.toThrow();
    expect(e.snapshot()).toEqual(before);
  });

  it('stale staging files of an interrupted run are cleaned for this bundle only; previous-version backups and unrelated files are kept', async () => {
    const e = existing('stale');
    writeFileSync(path.join(e.dir, 'img-001.png.andw-new-deadbeef'), 'STAGED');
    writeFileSync(path.join(e.dir, 'img-001.png.andw-old-deadbeef'), 'PREVIOUS');
    writeFileSync(path.join(e.dir, 'other.png.andw-new-deadbeef'), 'NOT-OURS');
    const r = req('NEW');
    await writeHtmlBundle(root, e.target, r, planOf(r));
    const files = readdirSync(e.dir);
    expect(files).not.toContain('img-001.png.andw-new-deadbeef');
    expect(files).toContain('img-001.png.andw-old-deadbeef');
    expect(files).toContain('other.png.andw-new-deadbeef');
    expect(files).toContain('mine.txt');
  });
});
