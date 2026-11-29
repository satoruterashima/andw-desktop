/**
 * Gathers everything the print / export view needs BEFORE it is shown: local images (through the root-bounded readImage IPC)
 * and Mermaid diagrams rendered to standalone SVG by the isolated sandbox (the SVG string comes back as data and is only ever
 * used as an <img> source or a file — it is never inserted into the app's DOM). Anything that cannot be produced is reported
 * with a reason; it is never silently dropped.
 */
import type { Root, RootContent, Definition } from 'mdast';
import { classifyImage } from '../../shared/links';
import { PRINT_MERMAID_VARS } from '../../shared/mermaid-theme';
import { EXPORT_ASSETS_TOKEN, validateDiagramSvg } from '../../shared/export';
import type { PrintAssets, PrintDiagram, PrintImage } from './PrintDocument';

export interface FetchedImage { ok: boolean; dataUrl?: string; reason?: string; ext?: string }
export interface FetchedDiagram { ok: boolean; svg?: string; width?: number; height?: number; reason?: string; code: string }

export interface Prepared {
  images: Map<string, FetchedImage>;
  diagrams: Map<number, FetchedDiagram>;
  /** Human-readable problems (Japanese), one per missing asset. */
  warnings: string[];
}

export function collectAssetRefs(tree: Root, docPath: string, definitions: Map<string, Definition>): { images: string[]; diagrams: { offset: number; code: string }[] } {
  const images = new Set<string>();
  const diagrams: { offset: number; code: string }[] = [];
  const addImage = (src: string) => {
    const t = classifyImage(src, docPath);
    if (t.kind === 'local') images.add(t.path);
  };
  const visit = (node: Root | RootContent): void => {
    if (node.type === 'image') addImage(node.url);
    else if (node.type === 'imageReference') {
      const def = definitions.get(node.identifier.toLowerCase());
      if (def) addImage(def.url);
    } else if (node.type === 'code' && node.lang?.toLowerCase() === 'mermaid') diagrams.push({ offset: node.position?.start.offset ?? -1, code: node.value });
    if ('children' in node) for (const child of node.children as RootContent[]) visit(child);
  };
  visit(tree);
  return { images: [...images], diagrams };
}

// ---- Mermaid → SVG through the sandbox (one hidden, isolated frame, diagrams rendered one after another) ----

type SvgReply = { ok: true; svg: string; width: number; height: number } | { ok: false; reason: string };

class DiagramRenderer {
  private frame: HTMLIFrameElement | null = null;
  private ready: Promise<void> | null = null;
  private seq = 0;

  private start(): Promise<void> {
    this.dispose();
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.title = 'Mermaid出力用';
    // Off-screen but laid out (a display:none frame would give Mermaid a zero-size document).
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1200px;height:800px;border:0;visibility:hidden;pointer-events:none';
    frame.src = './mermaid-sandbox/index.html';
    this.frame = frame;
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => { window.removeEventListener('message', on); reject(new Error('図の描画環境を起動できませんでした。')); }, 8000);
      const on = (event: MessageEvent) => {
        if (event.source !== frame.contentWindow || (event.data as { type?: string } | null)?.type !== 'ready') return;
        window.clearTimeout(timer);
        window.removeEventListener('message', on);
        resolve();
      };
      window.addEventListener('message', on);
    });
    document.body.append(frame);
    return this.ready;
  }

  async render(code: string): Promise<SvgReply> {
    try {
      if (!this.frame || !this.ready) await this.start();
      else await this.ready;
    } catch (error) {
      this.dispose();
      return { ok: false, reason: error instanceof Error ? error.message : '図の描画環境を起動できませんでした。' };
    }
    const frame = this.frame!;
    const id = `export-${(this.seq += 1)}`;
    const reply = await new Promise<SvgReply>((resolve) => {
      const timer = window.setTimeout(() => { window.removeEventListener('message', on); resolve({ ok: false, reason: '図の描画がタイムアウトしました。' }); }, 12000);
      const on = (event: MessageEvent) => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data as { type?: string; id?: string; svg?: unknown; width?: unknown; height?: unknown; message?: unknown } | null;
        if (!data || data.id !== id) return;
        window.clearTimeout(timer);
        window.removeEventListener('message', on);
        if (data.type === 'rendered' && typeof data.svg === 'string' && typeof data.width === 'number' && typeof data.height === 'number') resolve({ ok: true, svg: data.svg, width: data.width, height: data.height });
        else resolve({ ok: false, reason: typeof data.message === 'string' ? data.message : '図を解析できませんでした。' });
      };
      window.addEventListener('message', on);
      frame.contentWindow?.postMessage({ type: 'render', id, code, theme: 'light', vars: PRINT_MERMAID_VARS, forExport: true }, '*');
    });
    if (!reply.ok && reply.reason.includes('タイムアウト')) this.dispose(); // a stuck render cannot be cancelled: drop the frame
    return reply;
  }

  dispose(): void {
    this.frame?.remove();
    this.frame = null;
    this.ready = null;
  }
}

const EXT = /\.([a-z0-9]+)$/i;

/** True when the browser can really decode the image (extension and bytes were already checked in the main process, decoding was not). */
export async function canDecodeImage(dataUrl: string): Promise<boolean> {
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    return true;
  } catch {
    return false;
  }
}

export async function prepareAssets(tree: Root, docPath: string, rootId: string, definitions: Map<string, Definition>, isCancelled: () => boolean = () => false): Promise<Prepared> {
  const refs = collectAssetRefs(tree, docPath, definitions);
  const warnings: string[] = [];
  const images = new Map<string, FetchedImage>();
  await Promise.all(
    refs.images.map(async (path) => {
      try {
        const res = await window.andw.readImage(rootId, path);
        if (res.ok && !(await canDecodeImage(res.dataUrl))) {
          // The bytes were readable but are not a decodable image. Never let it silently disappear from the PDF / HTML:
          // it becomes an explicit placeholder (same as a missing file) and a warning that is also shown on the export result.
          images.set(path, { ok: false, reason: '画像として読み取れません（ファイルが壊れている可能性があります）。' });
          warnings.push(`画像を出力できません：${path}（画像として読み取れません。ファイルが壊れている可能性があります）`);
          return;
        }
        images.set(path, res.ok ? { ok: true, dataUrl: res.dataUrl, ext: (EXT.exec(path)?.[1] ?? 'png').toLowerCase() } : { ok: false, reason: res.message });
        if (!res.ok) warnings.push(`画像を出力できません：${path}（${res.message}）`);
      } catch {
        images.set(path, { ok: false, reason: '画像を読み込めませんでした。' });
        warnings.push(`画像を出力できません：${path}（読み込みに失敗しました）`);
      }
    }),
  );
  const diagrams = new Map<number, FetchedDiagram>();
  if (refs.diagrams.length > 0) {
    const renderer = new DiagramRenderer();
    try {
      let n = 0;
      for (const d of refs.diagrams) {
        n += 1;
        if (isCancelled()) break;
        const res = await renderer.render(d.code);
        const safe = res.ok ? validateDiagramSvg(res.svg) : null;
        if (res.ok && safe) diagrams.set(d.offset, { ok: true, svg: safe, width: res.width, height: res.height, code: d.code });
        else {
          const reason = res.ok ? '図に安全でない内容が含まれていました。' : res.reason;
          diagrams.set(d.offset, { ok: false, reason, code: d.code });
          warnings.push(`図${n}を出力できません：${reason}`);
        }
      }
    } finally {
      renderer.dispose();
    }
  }
  return { images, diagrams, warnings };
}

/** On-screen / PDF form: everything inline as data URLs (nothing to resolve, nothing external). */
export function inlineAssets(p: Prepared): PrintAssets {
  const images = new Map<string, PrintImage>();
  for (const [path, f] of p.images) images.set(path, f.ok && f.dataUrl ? { ok: true, src: f.dataUrl } : { ok: false, reason: f.reason ?? '読み込めません' });
  const diagrams = new Map<number, PrintDiagram>();
  for (const [offset, f] of p.diagrams) {
    diagrams.set(offset, f.ok && f.svg ? { ok: true, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(f.svg)}`, width: f.width ?? 0, height: f.height ?? 0 } : { ok: false, reason: f.reason ?? '描画できません' });
  }
  return { images, diagrams };
}

/** Static HTML form: files in `<name>_assets/`, referenced through the assets token the main process resolves. */
export function fileAssets(p: Prepared): { assets: PrintAssets; images: { name: string; path: string }[]; diagrams: { name: string; svg: string }[] } {
  const images = new Map<string, PrintImage>();
  const imageFiles: { name: string; path: string }[] = [];
  let i = 0;
  for (const [path, f] of p.images) {
    if (f.ok) {
      i += 1;
      const ext = f.ext === 'jpeg' ? 'jpg' : f.ext;
      const name = `img-${String(i).padStart(3, '0')}.${ext}`;
      imageFiles.push({ name, path });
      images.set(path, { ok: true, src: `${EXPORT_ASSETS_TOKEN}/${name}` });
    } else images.set(path, { ok: false, reason: f.reason ?? '読み込めません' });
  }
  const diagrams = new Map<number, PrintDiagram>();
  const diagramFiles: { name: string; svg: string }[] = [];
  let d = 0;
  for (const [offset, f] of p.diagrams) {
    if (f.ok && f.svg) {
      d += 1;
      const name = `diagram-${String(d).padStart(3, '0')}.svg`;
      diagramFiles.push({ name, svg: f.svg });
      diagrams.set(offset, { ok: true, src: `${EXPORT_ASSETS_TOKEN}/${name}`, width: f.width ?? 0, height: f.height ?? 0 });
    } else diagrams.set(offset, { ok: false, reason: f.reason ?? '描画できません' });
  }
  return { assets: { images, diagrams }, images: imageFiles, diagrams: diagramFiles };
}
