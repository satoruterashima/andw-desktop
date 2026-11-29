/**
 * Renders mdast to React elements. No dangerouslySetInnerHTML anywhere:
 * raw HTML is never interpreted, URLs are classified before use, images are
 * not fetched in P0 (docs/10_SECURITY_PRIVACY.md).
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Root, RootContent, PhrasingContent, Table, List, Code, Definition, FootnoteDefinition } from 'mdast';
import { Check, Copy, CodeXml, ShieldAlert, ExternalLink } from 'lucide-react';
import { BLOCKED_LINK_MESSAGES, classifyLink } from '../../shared/links';
import { collectBarePaths, findBarePaths } from '../../shared/bare-paths';
import { collectInlineCodePaths, isCodePathCandidate } from '../../shared/code-paths';
import { MAX_LINK_CHECKS, type LinkCheckResult } from '../../shared/ipc';
import { MermaidDiagram } from './MermaidDiagram';
import { ImageView } from './ImageView';
import type { ResolvedTheme } from '../../shared/settings';

export interface LinkHandlers {
  onAnchor(fragment: string): void;
  onDocument(path: string, fragment: string | null): void;
  onExternal(url: string): void;
  onBlocked(message: string): void;
  /** Opens the read-only folder view (a folder written as inline code, e.g. `examples/workspace/`). */
  onFolder(path: string): void;
  /** True when the scanned tree has this folder, so a link never leads to a "not found" folder page. */
  hasFolder(path: string): boolean;
}

interface Ctx {
  docPath: string;
  rootId: string;
  theme: ResolvedTheme;
  links: LinkHandlers;
  definitions: Map<string, Definition>;
  footnotes: Map<string, number>;
  /** Results of checking bare relative paths in prose (ADR-028); empty until the check returns. */
  bare: Map<string, LinkCheckResult>;
}

function headingId(node: { data?: { hProperties?: Record<string, unknown> } }): string | undefined {
  const id = node.data?.hProperties?.id;
  return typeof id === 'string' ? id : undefined;
}

function LinkView({ href, title, children, ctx }: { href: string; title?: string | null | undefined; children: ReactNode; ctx: Ctx }) {
  const target = classifyLink(href, ctx.docPath);
  if (target.kind === 'blocked') {
    const message = BLOCKED_LINK_MESSAGES[target.reason];
    return (
      <span className="md-link-blocked" title={message} tabIndex={0} role="link" aria-disabled="true" onClick={() => ctx.links.onBlocked(message)} onKeyDown={(e) => e.key === 'Enter' && ctx.links.onBlocked(message)}>
        {children}
        <ShieldAlert aria-hidden="true" className="md-link-icon" />
      </span>
    );
  }
  const onClick = (event: React.MouseEvent) => {
    event.preventDefault();
    if (target.kind === 'anchor') ctx.links.onAnchor(target.fragment);
    else if (target.kind === 'document') ctx.links.onDocument(target.path, target.fragment);
    else ctx.links.onExternal(target.url);
  };
  const display = target.kind === 'anchor' ? `#${target.fragment}` : target.kind === 'document' ? target.path : target.url;
  return (
    <a href={target.kind === 'anchor' ? `#${target.fragment}` : '#'} title={title ?? display} onClick={onClick} className={target.kind === 'external' ? 'md-link md-link-external' : 'md-link'}>
      {children}
      {target.kind === 'external' && <ExternalLink aria-label="（外部リンク）" className="md-link-icon" />}
    </a>
  );
}

/** A bare relative path in prose: openable when it exists in the root; otherwise a visible, explained dead link. */
function BareLink({ text, check, ctx }: { text: string; check: LinkCheckResult | undefined; ctx: Ctx }) {
  if (!check) return <>{text}</>; // not checked yet (or the check failed): plain text, no layout jump
  if (check.state === 'ok' && check.path) {
    const path = check.path;
    return (
      <a href="#" className="md-link md-link-bare" title={`${path} を開く`} onClick={(e) => { e.preventDefault(); ctx.links.onDocument(path, null); }}>
        {text}
      </a>
    );
  }
  const reason = check.reason ?? 'このリンクは開けません。';
  return (
    <span className={`md-link-bare-dead is-${check.state}`} tabIndex={0} role="link" aria-disabled="true" aria-label={`${text}（開けません）：${reason}`} data-tip={reason} onClick={() => ctx.links.onBlocked(reason)} onKeyDown={(e) => e.key === 'Enter' && ctx.links.onBlocked(reason)}>
      {text}
    </span>
  );
}

/** Inline code is code. It turns into a link only for an existing, root-safe Markdown file / folder; the text itself never changes. */
/** `plain` (inside an explicit link / link reference / footnote): always bare code, never an anchor — anchors must not nest. */
function InlineCode({ value, ctx, plain }: { value: string; ctx: Ctx; plain: boolean }) {
  const code = <code className="md-inline-code">{value}</code>;
  if (plain) return code;
  const check = ctx.bare.get(value);
  if (!check || check.state !== 'ok' || !check.path || !isCodePathCandidate(value)) return code;
  const path = check.path;
  if (check.kind === 'folder') {
    if (!ctx.links.hasFolder(path)) return code;
    return (
      <a href="#" className="md-link md-link-code" title={`フォルダ ${path} を開く`} onClick={(e) => { e.preventDefault(); ctx.links.onFolder(path); }}>
        {code}
      </a>
    );
  }
  return (
    <a href="#" className="md-link md-link-code" title={`${path} を開く`} onClick={(e) => { e.preventDefault(); ctx.links.onDocument(path, null); }}>
      {code}
    </a>
  );
}

function renderText(value: string, ctx: Ctx, noBare: boolean): ReactNode {
  if (noBare) return value;
  const matches = findBarePaths(value);
  if (matches.length === 0) return value;
  const out: ReactNode[] = [];
  let cursor = 0;
  matches.forEach((m, i) => {
    if (m.start > cursor) out.push(value.slice(cursor, m.start));
    out.push(<BareLink key={i} text={m.text} check={ctx.bare.get(m.text)} ctx={ctx} />);
    cursor = m.end;
  });
  if (cursor < value.length) out.push(value.slice(cursor));
  return out.map((n, i) => <Fragment key={i}>{n}</Fragment>);
}

function CodeBlock({ node, ctx }: { node: Code; ctx: Ctx }) {
  const [copied, setCopied] = useState(false);
  const lang = node.lang?.toLowerCase() ?? '';
  const isMermaid = lang === 'mermaid';
  const copy = async () => {
    if (await window.andw.copyText(node.value)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };
  if (isMermaid) return <MermaidDiagram code={node.value} theme={ctx.theme} />;
  return (
    <figure className="md-code">
      <figcaption className="md-code-head">
        <span className="md-code-lang">
          <CodeXml aria-hidden="true" />
          {lang || 'テキスト'}
        </span>
        <button type="button" className="md-code-copy" onClick={copy} aria-label={copied ? 'コピーしました' : 'コードをコピー'}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span>{copied ? 'コピー済み' : 'コピー'}</span>
        </button>
      </figcaption>
      <pre tabIndex={0}>
        <code>{node.value}</code>
      </pre>
    </figure>
  );
}

function TableView({ node, ctx }: { node: Table; ctx: Ctx }) {
  const [head, ...body] = node.children;
  const align = (i: number) => node.align?.[i] ?? undefined;
  const cls = (i: number) => (align(i) ? `md-align-${align(i)}` : undefined);
  return (
    <div className="md-table-wrap" tabIndex={0} role="region" aria-label="表">
      <table>
        {head && (
          <thead>
            <tr>
              {head.children.map((cell, i) => (
                <th key={i} className={cls(i)} scope="col">
                  {renderInline(cell.children, ctx)}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {body.map((row, r) => (
            <tr key={r}>
              {row.children.map((cell, i) => (
                <td key={i} className={cls(i)}>
                  {renderInline(cell.children, ctx)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ListView({ node, ctx }: { node: List; ctx: Ctx }) {
  const hasTasks = node.children.some((item) => typeof item.checked === 'boolean');
  const items = node.children.map((item, i) => {
    const task = typeof item.checked === 'boolean';
    return (
      <li key={i} className={task ? `md-task${item.checked ? ' is-done' : ''}` : undefined}>
        {task && (
          <span className="md-task-box" role="img" aria-label={item.checked ? '完了' : '未完了'}>
            {item.checked && <Check aria-hidden="true" />}
          </span>
        )}
        <div className="md-li-body">{renderBlocks(item.children, ctx, !node.spread && !item.spread)}</div>
      </li>
    );
  });
  const className = hasTasks ? 'md-list md-task-list' : 'md-list';
  return node.ordered ? (
    <ol className={className} start={node.start ?? undefined}>
      {items}
    </ol>
  ) : (
    <ul className={className}>{items}</ul>
  );
}

function renderInline(nodes: readonly PhrasingContent[], ctx: Ctx, noBare = false): ReactNode[] {
  return nodes.map((node, i) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={i}>{renderText(node.value, ctx, noBare)}</Fragment>;
      case 'strong':
        return <strong key={i}>{renderInline(node.children, ctx, noBare)}</strong>;
      case 'emphasis':
        return <em key={i}>{renderInline(node.children, ctx, noBare)}</em>;
      case 'delete':
        return <del key={i}>{renderInline(node.children, ctx, noBare)}</del>;
      case 'inlineCode':
        return <InlineCode key={i} value={node.value} ctx={ctx} plain={noBare} />;
      case 'break':
        return <br key={i} />;
      case 'link':
        return (
          <LinkView key={i} href={node.url} title={node.title} ctx={ctx}>
            {renderInline(node.children, ctx, true)}
          </LinkView>
        );
      case 'linkReference': {
        const def = ctx.definitions.get(node.identifier.toLowerCase());
        const children = renderInline(node.children, ctx, true);
        return def ? (
          <LinkView key={i} href={def.url} title={def.title} ctx={ctx}>
            {children}
          </LinkView>
        ) : (
          <Fragment key={i}>{children}</Fragment>
        );
      }
      case 'image': {
        const alt = node.alt ?? '';
        return <ImageView key={i} src={node.url} alt={alt} rootId={ctx.rootId} docPath={ctx.docPath} />;
      }
      case 'imageReference': {
        const alt = node.alt ?? '';
        const def = ctx.definitions.get(node.identifier.toLowerCase());
        if (!def) return null;
        return <ImageView key={i} src={def.url} alt={alt} rootId={ctx.rootId} docPath={ctx.docPath} />;
      }
      case 'footnoteReference': {
        const n = ctx.footnotes.get(node.identifier) ?? 0;
        return (
          <sup key={i} className="md-fn-ref">
            <a href={`#fn-${n}`} onClick={(e) => { e.preventDefault(); ctx.links.onAnchor(`fn-${n}`); }} aria-label={`脚注${n}`}>
              {n}
            </a>
          </sup>
        );
      }
      case 'html':
        // Inline raw HTML is not rendered (security policy).
        return null;
      default:
        return null;
    }
  });
}

function renderBlocks(nodes: readonly RootContent[], ctx: Ctx, tight = false): ReactNode[] {
  return nodes.map((node, i) => {
    switch (node.type) {
      case 'paragraph':
        return tight ? <Fragment key={i}>{renderInline(node.children, ctx)}</Fragment> : <p key={i}>{renderInline(node.children, ctx)}</p>;
      case 'heading': {
        const Tag = `h${node.depth}` as 'h1';
        const id = headingId(node);
        return (
          <Tag key={i} id={id} tabIndex={-1}>
            {renderInline(node.children, ctx)}
          </Tag>
        );
      }
      case 'thematicBreak':
        return <hr key={i} />;
      case 'blockquote':
        return <blockquote key={i}>{renderBlocks(node.children, ctx)}</blockquote>;
      case 'list':
        return <ListView key={i} node={node} ctx={ctx} />;
      case 'code':
        return <CodeBlock key={i} node={node} ctx={ctx} />;
      case 'table':
        return <TableView key={i} node={node} ctx={ctx} />;
      case 'html':
        return (
          <p key={i} className="md-html-blocked" role="note">
            <ShieldAlert aria-hidden="true" />
            この位置のHTMLは安全のため表示していません。
          </p>
        );
      case 'definition':
      case 'footnoteDefinition':
        return null;
      default:
        return null;
    }
  });
}

export function MarkdownView({
  tree,
  docPath,
  rootId,
  theme,
  links,
  definitions,
}: {
  tree: Root;
  docPath: string;
  rootId: string;
  theme: ResolvedTheme;
  links: LinkHandlers;
  definitions: Map<string, Definition>;
}) {
  const footnoteDefs = tree.children.filter((n): n is FootnoteDefinition => n.type === 'footnoteDefinition');
  const footnotes = new Map<string, number>(footnoteDefs.map((d, i) => [d.identifier, i + 1]));
  const candidates = useMemo(() => {
    const prose = collectBarePaths(tree);
    const seen = new Set(prose);
    return [...prose, ...collectInlineCodePaths(tree).filter((c) => !seen.has(c))].slice(0, MAX_LINK_CHECKS);
  }, [tree]);
  const [bare, setBare] = useState<Map<string, LinkCheckResult>>(() => new Map());
  useEffect(() => {
    if (candidates.length === 0) {
      setBare((prev) => (prev.size === 0 ? prev : new Map()));
      return;
    }
    let alive = true;
    window.andw.checkLinks(rootId, docPath, candidates).then(
      (results) => alive && setBare(new Map(results.map((r) => [r.text, r]))),
      () => alive && setBare(new Map()),
    );
    return () => {
      alive = false;
    };
  }, [candidates, rootId, docPath]);
  const ctx: Ctx = { docPath, rootId, theme, links, definitions, footnotes, bare };
  return (
    <>
      {renderBlocks(tree.children, ctx)}
      {footnoteDefs.length > 0 && (
        <section className="md-footnotes" aria-label="脚注">
          <ol>
            {footnoteDefs.map((def, i) => (
              <li key={def.identifier} id={`fn-${i + 1}`} tabIndex={-1}>
                {renderBlocks(def.children, ctx, true)}
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
