import { ListChecks, Network, Plug, FlaskConical } from 'lucide-react';
import type { ReactNode } from 'react';
import { isSpecIndexEmpty, type IdItem, type SpecIndex, type SpecTarget } from '../markdown/spec-index';

interface Props {
  index: SpecIndex;
  onJump(target: SpecTarget): void;
}

const TITLES = { requirements: '要件ID索引', testing: 'テスト索引', api: 'エンドポイント索引', design: '設計索引' } as const;
const ICONS = { requirements: ListChecks, testing: FlaskConical, api: Plug, design: Network } as const;
const EMPTY_NOTE = {
  requirements: '要件IDの記載が見つかりません。通常の文書として表示しています。',
  testing: 'テストケースIDの記載が見つかりません。通常の文書として表示しています。',
  api: 'HTTPメソッドとパスの記載が見つかりません。通常の仕様書として表示しています。',
  design: '図・コンポーネント・参照節の記載が見つかりません。通常の文書として表示しています。',
} as const;

function Jump({ target, onJump, className, children, title }: { target: SpecTarget | null; onJump(t: SpecTarget): void; className?: string; children: ReactNode; title?: string }) {
  if (!target) return <span className={className}>{children}</span>;
  const href = target.type === 'heading' ? `#${target.id}` : target.fallback ? `#${target.fallback}` : '#';
  return (
    <a
      href={href}
      className={className}
      title={title}
      onClick={(e) => {
        e.preventDefault();
        onJump(target);
      }}
    >
      {children}
    </a>
  );
}

function IdList({ items, onJump, testing }: { items: IdItem[]; onJump(t: SpecTarget): void; testing: boolean }) {
  return (
    <ul className="spec-list" data-testid="spec-items">
      {items.map((it, i) => (
        <li key={`${it.id}-${i}`} className="spec-item" data-spec-id={it.id} data-dup={it.dup > 1 ? 'true' : undefined}>
          <Jump target={it.target} onJump={onJump} className="spec-link" title={it.title}>
            <span className="spec-id">{it.id}</span>
            {it.title !== it.id && <span className="spec-title">{it.title}</span>}
          </Jump>
          <span className="spec-meta">
            {it.dup > 1 && <span className="spec-chip is-conflict" title="同じIDが複数の箇所にあります（統合していません）">重複 ×{it.dup}</span>}
            {it.priority && <span className="spec-chip" title="文書に明記された重要度">重要度 {it.priority}</span>}
            {testing && it.result && <span className={`spec-chip is-result-${it.resultTone}`} title="文書に明記された結果">{it.result}</span>}
          </span>
          {it.acceptance && (
            <span className="spec-accept">
              <span className="spec-accept-label">受入条件</span> {it.acceptance}
            </span>
          )}
          {!it.acceptance && it.acceptanceTarget && (
            <Jump target={it.acceptanceTarget} onJump={onJump} className="spec-accept-link">受入条件の節へ</Jump>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Right-panel "専用索引" (V-04). Pure navigation UI — it is not part of the document body, so PDF / HTML output ignore it. */
export function SpecIndexPanel({ index, onJump }: Props) {
  const Icon = ICONS[index.kind];
  const empty = isSpecIndexEmpty(index);
  return (
    <section className="outline-section spec-index" data-testid="spec-index" data-kind={index.kind} data-empty={empty ? 'true' : undefined} aria-label={TITLES[index.kind]}>
      <h2 className="outline-title"><Icon aria-hidden="true" />{TITLES[index.kind]}</h2>
      {empty ? (
        <p className="outline-empty spec-empty">{EMPTY_NOTE[index.kind]}</p>
      ) : (
        <>
          {(index.kind === 'requirements' || index.kind === 'testing') && (
            <>
              <p className="spec-summary" data-testid="spec-count">
                {index.kind === 'requirements' ? '要件ID' : 'テストケースID'} <strong>{index.items.length}</strong> 件
                {index.duplicates.length > 0 && <span className="spec-conflict"> ／ 重複ID {index.duplicates.length} 件: {index.duplicates.join('、')}</span>}
              </p>
              {index.kind === 'testing' && (
                <p className="spec-summary spec-results" data-testid="spec-results">
                  文書に明記された結果：PASS系 {index.counts.pass} ／ FAIL系 {index.counts.fail} ／ SKIP系 {index.counts.skip}
                  {index.counts.other > 0 && ` ／ その他 ${index.counts.other}`} ／ 記載なし {index.counts.none}
                </p>
              )}
              <IdList items={index.items} onJump={onJump} testing={index.kind === 'testing'} />
            </>
          )}
          {index.kind === 'api' && (
            <>
              <p className="spec-summary" data-testid="spec-count">
                エンドポイント <strong>{index.endpoints.length}</strong> 件
                <span className="spec-conflict"> ／ {Object.entries(index.methods).map(([m, n]) => `${m} ${n}`).join('・')}</span>
              </p>
              <ul className="spec-list" data-testid="spec-items">
                {index.endpoints.map((e, i) => (
                  <li key={`${e.method}${e.path}${i}`} className="spec-item" data-method={e.method} data-dup={e.dup > 1 ? 'true' : undefined}>
                    <Jump target={e.target} onJump={onJump} className="spec-link" title={e.section}>
                      <span className={`spec-method m-${e.method.toLowerCase()}`}>{e.method}</span>
                      <code className="spec-path">{e.path}</code>
                    </Jump>
                    {(e.summary || (e.section && e.section !== `${e.method} ${e.path}`)) && <span className="spec-sub">{e.summary ?? e.section}</span>}
                    {e.dup > 1 && <span className="spec-chip is-conflict" title="同じメソッドとパスが複数の節にあります">重複記載 ×{e.dup}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {index.kind === 'design' && (
            <>
              {index.sections.length > 0 && (
                <>
                  <h3 className="spec-sub-title">主要セクション</h3>
                  <ul className="spec-list" data-testid="spec-sections">
                    {index.sections.map((s) => (
                      <li key={s.id} className="spec-item">
                        <Jump target={{ type: 'heading', id: s.id }} onJump={onJump} className="spec-link"><span className="spec-title">{s.text}</span></Jump>
                        {s.diagrams > 0 && <span className="spec-chip">図 {s.diagrams}</span>}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {index.diagrams.length > 0 && (
                <>
                  <h3 className="spec-sub-title">図ナビゲーション <span className="spec-count-inline">{index.diagrams.length} 件</span></h3>
                  <ul className="spec-list" data-testid="spec-diagrams">
                    {index.diagrams.map((d) => (
                      <li key={d.index} className="spec-item" data-diagram={d.index}>
                        <Jump target={d.target} onJump={onJump} className="spec-link">
                          <span className="spec-id">{d.label}</span>
                          {d.section && <span className="spec-title">{d.section}</span>}
                        </Jump>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {index.components.length > 0 && (
                <>
                  <h3 className="spec-sub-title">コンポーネント</h3>
                  <ul className="spec-list" data-testid="spec-components">
                    {index.components.map((c) => (
                      <li key={c.id} className="spec-item"><Jump target={{ type: 'heading', id: c.id }} onJump={onJump} className="spec-link"><span className="spec-title">{c.text}</span></Jump></li>
                    ))}
                  </ul>
                </>
              )}
              {index.related.length > 0 && (
                <>
                  <h3 className="spec-sub-title">関連節（文書内リンク）</h3>
                  <ul className="spec-list" data-testid="spec-related">
                    {index.related.map((c) => (
                      <li key={c.id} className="spec-item"><Jump target={{ type: 'heading', id: c.id }} onJump={onJump} className="spec-link"><span className="spec-title">{c.text}</span></Jump></li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
