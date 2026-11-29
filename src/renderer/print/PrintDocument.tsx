/**
 * Print / static-HTML view of a document (docs/07_RENDER_EXPORT.md).
 * Built from the SAME mdast tree as the interactive view, with the same link / image classification, but with no hooks, no
 * effects and no IPC: given the already-resolved assets it renders to plain markup, so the print preview, the PDF and the
 * static HTML are guaranteed to show the same content (`renderToStaticMarkup` produces the HTML file from this component).
 * Raw HTML in the Markdown is never emitted (a visible note takes its place); external links are printed as text + address.
 */
import { Fragment, type ReactNode } from 'react';
import type { Root, RootContent, PhrasingContent, Table, List, Code, Definition, FootnoteDefinition } from 'mdast';
import { classifyImage, classifyLink } from '../../shared/links';

export type PrintImage = { ok: true; src: string } | { ok: false; reason: string };
export type PrintDiagram = { ok: true; src: string; width: number; height: number } | { ok: false; reason: string };

export interface PrintAssets {
  /** Keyed by the root-relative image path. */
  images: Map<string, PrintImage>;
  /** Keyed by the code block's source offset. */
  diagrams: Map<number, PrintDiagram>;
}

export interface PrintDocumentProps {
  tree: Root;
  docPath: string;
  definitions: Map<string, Definition>;
  assets: PrintAssets;
  /**
   * Prefix for every element id / in-page link target this view emits. The print preview passes one so its ids never collide with the
   * (hidden) reading view's: printToPDF resolves `#id` links to the FIRST element with that id, and an element that is not rendered
   * produces no PDF destination, which left every internal link in the PDF dead. The static HTML export passes none (unchanged).
   */
  idPrefix?: string;
}

interface Ctx extends PrintDocumentProps {
  footnotes: Map<string, number>;
}

function headingId(node: { data?: { hProperties?: Record<string, unknown> } }): string | undefined {
  const id = node.data?.hProperties?.id;
  return typeof id === 'string' ? id : undefined;
}

function Img({ src, alt, ctx }: { src: string; alt: string; ctx: Ctx }) {
  const target = classifyImage(src, ctx.docPath);
  if (target.kind !== 'local') return <span className="pd-missing" role="note">［画像を出力しませんでした：{alt || src.slice(0, 80)}（外部・安全でない参照）］</span>;
  const found = ctx.assets.images.get(target.path);
  if (!found) return <span className="pd-missing" role="note">［画像を出力できませんでした：{alt || target.path}］</span>;
  if (!found.ok) return <span className="pd-missing" role="note">［画像を出力できませんでした：{alt || target.path}（{found.reason}）］</span>;
  return <img className="pd-image" src={found.src} alt={alt} />;
}

function Inline({ nodes, ctx }: { nodes: readonly PhrasingContent[]; ctx: Ctx }): ReactNode {
  return nodes.map((node, i) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={i}>{node.value}</Fragment>;
      case 'strong':
        return <strong key={i}><Inline nodes={node.children} ctx={ctx} /></strong>;
      case 'emphasis':
        return <em key={i}><Inline nodes={node.children} ctx={ctx} /></em>;
      case 'delete':
        return <del key={i}><Inline nodes={node.children} ctx={ctx} /></del>;
      case 'inlineCode':
        return <code key={i} className="pd-inline-code">{node.value}</code>;
      case 'break':
        return <br key={i} />;
      case 'link':
        return <Link key={i} href={node.url} ctx={ctx}><Inline nodes={node.children} ctx={ctx} /></Link>;
      case 'linkReference': {
        const def = ctx.definitions.get(node.identifier.toLowerCase());
        const children = <Inline nodes={node.children} ctx={ctx} />;
        return def ? <Link key={i} href={def.url} ctx={ctx}>{children}</Link> : <Fragment key={i}>{children}</Fragment>;
      }
      case 'image':
        return <Img key={i} src={node.url} alt={node.alt ?? ''} ctx={ctx} />;
      case 'imageReference': {
        const def = ctx.definitions.get(node.identifier.toLowerCase());
        return def ? <Img key={i} src={def.url} alt={node.alt ?? ''} ctx={ctx} /> : null;
      }
      case 'footnoteReference': {
        const n = ctx.footnotes.get(node.identifier) ?? 0;
        return <sup key={i} className="pd-fn-ref"><a href={`#${ctx.idPrefix ?? ''}fn-${n}`}>{n}</a></sup>;
      }
      default:
        return null; // inline raw HTML is never rendered
    }
  });
}

/** In-page anchors stay links; everything else is printed as text (+ the address for external links) — no link is followed from a print. */
function Link({ href, children, ctx }: { href: string; children: ReactNode; ctx: Ctx }) {
  const target = classifyLink(href, ctx.docPath);
  if (target.kind === 'anchor') return <a href={`#${ctx.idPrefix ?? ''}${target.fragment}`}>{children}</a>;
  if (target.kind === 'external') return <span className="pd-link">{children}<span className="pd-url">（{target.url}）</span></span>;
  return <span className="pd-link">{children}</span>;
}

function CodeBlock({ node, ctx }: { node: Code; ctx: Ctx }) {
  const lang = node.lang?.toLowerCase() ?? '';
  if (lang === 'mermaid') {
    const found = ctx.assets.diagrams.get(node.position?.start.offset ?? -1);
    if (found?.ok) return <figure className="pd-diagram"><img src={found.src} width={found.width} height={found.height} alt="Mermaid図" /></figure>;
    return (
      <figure className="pd-diagram-error" role="note">
        <p>［図を出力できませんでした：{found && !found.ok ? found.reason : '描画結果がありません'}］ 元のコードを示します。</p>
        <pre><code>{node.value}</code></pre>
      </figure>
    );
  }
  return (
    <figure className="pd-code">
      {lang && <figcaption>{lang}</figcaption>}
      <pre><code>{node.value}</code></pre>
    </figure>
  );
}

function TableBlock({ node, ctx }: { node: Table; ctx: Ctx }) {
  const [head, ...body] = node.children;
  const cls = (i: number) => (node.align?.[i] ? `pd-align-${node.align[i]}` : undefined);
  return (
    <table className="pd-table">
      {head && (
        <thead>
          <tr>{head.children.map((cell, i) => <th key={i} className={cls(i)} scope="col"><Inline nodes={cell.children} ctx={ctx} /></th>)}</tr>
        </thead>
      )}
      <tbody>
        {body.map((row, r) => (
          <tr key={r}>{row.children.map((cell, i) => <td key={i} className={cls(i)}><Inline nodes={cell.children} ctx={ctx} /></td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}

function ListBlock({ node, ctx }: { node: List; ctx: Ctx }) {
  const items = node.children.map((item, i) => {
    const task = typeof item.checked === 'boolean';
    return (
      <li key={i} className={task ? 'pd-task' : undefined}>
        {task && <span className="pd-task-box" aria-label={item.checked ? '完了' : '未完了'}>{item.checked ? '☑' : '☐'}</span>}
        <div className="pd-li-body"><Blocks nodes={item.children} ctx={ctx} tight={!node.spread && !item.spread} /></div>
      </li>
    );
  });
  return node.ordered ? <ol start={node.start ?? undefined}>{items}</ol> : <ul>{items}</ul>;
}

function Blocks({ nodes, ctx, tight = false }: { nodes: readonly RootContent[]; ctx: Ctx; tight?: boolean }): ReactNode {
  return nodes.map((node, i) => {
    switch (node.type) {
      case 'paragraph':
        return tight ? <Fragment key={i}><Inline nodes={node.children} ctx={ctx} /></Fragment> : <p key={i}><Inline nodes={node.children} ctx={ctx} /></p>;
      case 'heading': {
        const Tag = `h${node.depth}` as 'h1';
        return <Tag key={i} id={headingId(node) === undefined ? undefined : `${ctx.idPrefix ?? ''}${headingId(node)}`}><Inline nodes={node.children} ctx={ctx} /></Tag>;
      }
      case 'thematicBreak':
        return <hr key={i} />;
      case 'blockquote':
        return <blockquote key={i}><Blocks nodes={node.children} ctx={ctx} /></blockquote>;
      case 'list':
        return <ListBlock key={i} node={node} ctx={ctx} />;
      case 'code':
        return <CodeBlock key={i} node={node} ctx={ctx} />;
      case 'table':
        return <TableBlock key={i} node={node} ctx={ctx} />;
      case 'html':
        return <p key={i} className="pd-missing" role="note">［この位置のHTMLは安全のため出力していません］</p>;
      default:
        return null; // definitions / footnote definitions are handled elsewhere
    }
  });
}

export function PrintDocument(props: PrintDocumentProps) {
  const footnoteDefs = props.tree.children.filter((n): n is FootnoteDefinition => n.type === 'footnoteDefinition');
  const ctx: Ctx = { ...props, footnotes: new Map(footnoteDefs.map((d, i) => [d.identifier, i + 1])) };
  return (
    <>
      <Blocks nodes={props.tree.children} ctx={ctx} />
      {footnoteDefs.length > 0 && (
        <section className="pd-footnotes" aria-label="脚注">
          <ol>
            {footnoteDefs.map((def, i) => (
              <li key={def.identifier} id={`${ctx.idPrefix ?? ''}fn-${i + 1}`}><Blocks nodes={def.children} ctx={ctx} tight /></li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
