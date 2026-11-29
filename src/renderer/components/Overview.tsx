import { Boxes, Layers, Eye, FileText, CircleAlert, TriangleAlert, CircleCheck, ClipboardCopy, ArrowRight, Folder, FileCog, Ban, FilePlus2 } from 'lucide-react';
import type { DocumentRole, ProjectView, RootSnapshot, SetupStatus, SetupTarget } from '../../shared/model';
import { isSetupCreateSupported } from '../../shared/setup-create';
import { SETUP_MODE_BY_STATUS, SETUP_MODE_LABEL } from '../../shared/setup-prompt';
import { ROLE_META } from '../roles';
import { IssueList } from './IssueList';
import { KIND_LABEL } from './Sidebar';

const KIND_ICON = { workspace: Boxes, project: Layers, quick: Eye } as const;

function roleCounts(project: ProjectView): [DocumentRole, number][] {
  const map = new Map<DocumentRole, number>();
  for (const doc of project.documents) map.set(doc.role, (map.get(doc.role) ?? 0) + 1);
  return [...map.entries()];
}

function firstFile(snapshot: RootSnapshot): string | null {
  const stack = [...snapshot.tree];
  while (stack.length) {
    const node = stack.shift()!;
    if (node.kind === 'file') return node.path;
    if (node.children) stack.push(...node.children);
  }
  return null;
}

const SETUP_STATUS: Record<SetupStatus, { label: string; Icon: typeof CircleCheck; hint: string }> = {
  configured: { label: '設定済み', Icon: CircleCheck, hint: 'ANDW.mdがあり、形式も有効です。' },
  unconfigured: { label: '未設定', Icon: FilePlus2, hint: 'フォルダはありますが、ANDW.mdがありません。' },
  'needs-review': { label: '要確認', Icon: TriangleAlert, hint: 'ANDW.mdはありますが、形式やIDなどに問題があります。' },
  unavailable: { label: '参照不可', Icon: Ban, hint: 'フォルダが無い、または選択したフォルダの外を指しているため参照できません。' },
};
const SETUP_KIND: Record<SetupTarget['kind'], string> = { workspace: 'Workspace', project: 'Project', quick: 'Quick View' };
const SETUP_BUTTON: Record<'new' | 'update' | 'fix', string> = { new: 'AIへのセットアップ指示をコピー', update: '更新案の作成指示をコピー', fix: '修正案の作成指示をコピー' };

/** ANDW.md settings of the root and of every Project registered in a Workspace. Read-only: a button only copies text when pressed. */
function SetupSection({ snapshot, onCopySetup, onStartSetup, canCreate }: { snapshot: RootSnapshot; onCopySetup(target: SetupTarget): void; onStartSetup(target: SetupTarget): void; canCreate: boolean }) {
  const targets = snapshot.setupTargets;
  return (
    <section className="overview-section setup-section" aria-labelledby="setup-title">
      <h2 id="setup-title" className="section-title">ANDW.md設定 <span className="count-pill">{targets.length}</span></h2>
      <p className="section-lead">
        ANDWが書き込めるのは、<strong>ANDW.mdが未設定の対象に、新しいANDW.mdを1ファイル作成するときだけ</strong>です（保存先と全文を確認して「作成」を押したときのみ）。
        既存のANDW.mdや文書は、壊れていても変更・上書きしません。AIエージェントに任せる場合は、指示をコピーできます（指示には、対象のルート相対パスと名称だけが含まれ、絶対パス・ファイル本文・環境変数は含まれません）。
      </p>
      <ul className="setup-list">
        {targets.map((t) => {
          const st = SETUP_STATUS[t.status];
          const mode = SETUP_MODE_BY_STATUS[t.status];
          return (
            <li key={t.targetId} className={`setup-row status-${t.status}`} data-target={t.targetId} data-status={t.status} data-fingerprint={t.fingerprint}>
              <div className="setup-main">
                <span className={`kind-badge kind-${t.kind}`}>{SETUP_KIND[t.kind]}</span>
                <strong className="setup-name">{t.name}</strong>
                <span className={`status-chip setup-status status-${t.status}`} title={st.hint}>
                  <st.Icon aria-hidden="true" />
                  {st.label}
                </span>
              </div>
              <p className="setup-paths">
                フォルダ <code>{t.dirPath === '' ? './' : t.dirPath}</code> ・ 定義ファイル <code>{t.definitionPath}</code>
              </p>
              {t.reason && <p className="setup-reason">{t.reason}</p>}
              <div className="setup-actions">
                {t.status === 'unconfigured' && !canCreate && <span className="setup-disabled" data-testid="setup-os-unsupported"><Ban aria-hidden="true" />このOSではANDW.mdのアプリ内作成に未対応です（Windowsのみ）。AIへの指示をコピーして作成できます。</span>}
                {t.status === 'unconfigured' && canCreate && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => onStartSetup(t)} data-action="create">
                    <FilePlus2 aria-hidden="true" />
                    ANDWで初期設定
                  </button>
                )}
                {mode ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => onCopySetup(t)} data-mode={mode}>
                    <ClipboardCopy aria-hidden="true" />
                    {SETUP_BUTTON[mode]}
                  </button>
                ) : (
                  <span className="setup-disabled">
                    <FileCog aria-hidden="true" />
                    新規作成も指示のコピーもできません（{t.reason ? '上の理由を解消してください' : st.hint}）
                  </span>
                )}
                {t.status === 'needs-review' && <span className="setup-disabled"><Ban aria-hidden="true" />既存のANDW.mdがあるため、ANDWは新規作成しません（上書き・修復は行いません）。</span>}
              </div>
            </li>
          );
        })}
      </ul>
      {snapshot.setupTruncated && <p className="section-lead">対象が多いため、先頭 {targets.length} 件だけを表示しています。</p>}
    </section>
  );
}

/** V-02 Workspace Explorer (overview of the opened root). */
export function Overview({ snapshot, onSelect, onCopySetup, onStartSetup }: { snapshot: RootSnapshot; onSelect(path: string): void; onCopySetup(target: SetupTarget): void; onStartSetup(target: SetupTarget): void }) {
  const canCreate = isSetupCreateSupported(window.andw.info.platform);
  const KindIcon = KIND_ICON[snapshot.kind];
  const docCount = snapshot.projects.reduce((n, p) => n + p.documents.length, 0);
  const allIssues = [...snapshot.definition.issues, ...snapshot.projects.flatMap((p) => p.issues)];
  const first = firstFile(snapshot);

  return (
    <div className="overview page-enter">
      <header className="overview-head">
        <span className={`kind-badge kind-${snapshot.kind}`}>
          <KindIcon aria-hidden="true" />
          {KIND_LABEL[snapshot.kind]}
        </span>
        <h1 className="overview-title" tabIndex={-1}>{snapshot.title}</h1>
        <p className="overview-path">
          <Folder aria-hidden="true" />
          {snapshot.folderName}
        </p>
        <dl className="stat-row">
          {snapshot.kind === 'workspace' && (
            <div className="stat"><dt>Project</dt><dd>{snapshot.projects.length}</dd></div>
          )}
          {snapshot.kind !== 'quick' && (
            <div className="stat"><dt>登録文書</dt><dd>{docCount}</dd></div>
          )}
          <div className="stat"><dt>Markdown</dt><dd>{snapshot.markdownFileCount.toLocaleString('ja-JP')}</dd></div>
          <div className="stat">
            <dt>定義の状態</dt>
            <dd className={`stat-status status-${snapshot.definition.status}`}>
              {snapshot.definition.status === 'valid' && <><CircleCheck aria-hidden="true" />有効</>}
              {snapshot.definition.status === 'invalid' && <><CircleAlert aria-hidden="true" />問題あり</>}
              {snapshot.definition.status === 'absent' && <><Eye aria-hidden="true" />ANDW.mdなし</>}
            </dd>
          </div>
        </dl>
      </header>

      {snapshot.kind === 'quick' && (
        <section className="callout tone-info" aria-labelledby="quick-title">
          <h2 id="quick-title">Quick Viewで表示しています</h2>
          <p>
            {snapshot.definition.status === 'invalid'
              ? 'ANDW.mdを解釈できなかったため、役割による分類は行わず、フォルダ構成のままMarkdownを表示しています。ANDW.mdは変更していません。'
              : 'このフォルダにはANDW.mdがありません。フォルダ構成のままMarkdownを閲覧できます。下の「ANDW.md設定」から、確認したうえでANDW.mdを新規作成できます（それ以外のファイルは変更しません）。'}
          </p>
          <div className="callout-actions">
            {first && (
              <button type="button" className="btn btn-primary" onClick={() => onSelect(first)}>
                <FileText aria-hidden="true" />
                最初の文書を開く
              </button>
            )}
          </div>
        </section>
      )}

      <SetupSection snapshot={snapshot} onCopySetup={onCopySetup} onStartSetup={onStartSetup} canCreate={canCreate} />

      {allIssues.length > 0 && (
        <section className="overview-section" aria-labelledby="issues-title">
          <h2 id="issues-title" className="section-title">
            確認が必要な項目 <span className="count-pill">{allIssues.length}</span>
          </h2>
          <p className="section-lead">ANDWは定義を自動修正しません。ANDW.mdを編集するか、AIエージェントに修正を依頼してください。</p>
          <IssueList issues={allIssues} />
        </section>
      )}

      {snapshot.kind !== 'quick' && (
        <section className="overview-section" aria-labelledby="projects-title">
          <h2 id="projects-title" className="section-title">{snapshot.kind === 'workspace' ? 'Project' : '文書'}</h2>
          {snapshot.projects.length === 0 && <p className="empty-inline">Workspaceに登録されたProjectはありません。</p>}
          <div className="project-grid">
            {snapshot.projects.map((project) => {
              const firstDoc = project.documents.find((d) => d.state === 'ok');
              const StatusIcon = project.status === 'error' ? CircleAlert : project.status === 'warning' ? TriangleAlert : CircleCheck;
              return (
                <article key={`${project.id}-${project.dirPath}`} className={`project-card status-${project.status}`}>
                  <header>
                    <h3>{project.name}</h3>
                    <span className={`status-chip status-${project.status}`}>
                      <StatusIcon aria-hidden="true" />
                      {project.status === 'ok' ? '正常' : project.status === 'warning' ? '注意' : 'エラー'}
                    </span>
                  </header>
                  <p className="project-card-path"><code>{project.dirPath || './'}</code> ・ id: <code>{project.id}</code></p>
                  {project.documents.length > 0 ? (
                    <ul className="role-chips" aria-label="文書の役割">
                      {roleCounts(project).map(([role, n]) => {
                        const meta = ROLE_META[role];
                        const Icon = meta.icon;
                        return (
                          <li key={role} className={`role-chip tone-${meta.tone}`}>
                            <Icon aria-hidden="true" />
                            {meta.label}
                            {n > 1 && <span className="role-chip-n">×{n}</span>}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="empty-inline">表示できる文書がありません。</p>
                  )}
                  {firstDoc && (
                    <button type="button" className="btn btn-ghost btn-sm card-action" onClick={() => onSelect(firstDoc.path)}>
                      読み始める
                      <ArrowRight aria-hidden="true" />
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
