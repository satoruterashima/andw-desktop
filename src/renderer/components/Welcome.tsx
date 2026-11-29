import { FolderOpen, FileSearch, Layers, Sparkles, Lock, Loader2, CircleAlert } from 'lucide-react';
import { LogoMark } from './Logo';

interface Props {
  opening: boolean;
  error: string | null;
  onOpen(): void;
}

/** V-01 Welcome / Open Folder. */
export function Welcome({ opening, error, onOpen }: Props) {
  return (
    <main className="welcome" aria-labelledby="welcome-title">
      <div className="welcome-inner">
        <div className="welcome-hero enter">
          <div className="welcome-mark">
            <LogoMark size={52} />
          </div>
          <p className="welcome-eyebrow">ANDW — AI-Native Document Workspace</p>
          <h1 id="welcome-title" className="welcome-title">
            AIが書く。<span className="welcome-title-accent">ANDWが魅せる。</span>
          </h1>
          <p className="welcome-lead">
            Claude CodeやCodexが書いたMarkdownを、読みやすいドキュメントとして表示します。
            <br />
            フォルダを選ぶだけで始められます。ファイルは読み取り専用で開きます。
          </p>
          <div className="welcome-actions">
            <button type="button" className="btn btn-primary btn-lg" onClick={onOpen} disabled={opening} aria-keyshortcuts="Control+O">
              {opening ? <Loader2 aria-hidden="true" className="spin" /> : <FolderOpen aria-hidden="true" />}
              {opening ? 'フォルダを読み込み中…' : 'フォルダを開く'}
            </button>
            <kbd className="kbd-hint" aria-hidden="true">Ctrl + O</kbd>
          </div>
          {error && (
            <p className="welcome-error" role="alert">
              <CircleAlert aria-hidden="true" />
              {error}
            </p>
          )}
        </div>

        <ol className="welcome-steps" aria-label="はじめかた">
          <li className="welcome-step enter enter-1">
            <span className="welcome-step-icon"><FileSearch aria-hidden="true" /></span>
            <span className="welcome-step-no">1</span>
            <h2>そのまま読む</h2>
            <p>ANDW.mdがなくても、フォルダ内のMarkdownを<strong>Quick View</strong>で閲覧できます。</p>
          </li>
          <li className="welcome-step enter enter-2">
            <span className="welcome-step-icon"><Layers aria-hidden="true" /></span>
            <span className="welcome-step-no">2</span>
            <h2>ANDW.mdで整理する</h2>
            <p>Workspace・Projectと文書の役割（要件定義・設計・テスト等）を定義すると、役割別に並びます。</p>
          </li>
          <li className="welcome-step enter enter-3">
            <span className="welcome-step-icon"><Sparkles aria-hidden="true" /></span>
            <span className="welcome-step-no">3</span>
            <h2>ANDWで初期設定</h2>
            <p>フォルダを開き、<strong>概要</strong>の「ANDW.md設定」から初期設定できます。保存先と内容を確認し、ボタンを押すまで何も書き込みません。</p>
          </li>
        </ol>

        <p className="welcome-privacy">
          <Lock aria-hidden="true" />
          文書はこのPCの中だけで表示します。外部送信・AI API利用・文書の書き換えは行いません（ANDW.mdの新規作成は、確認画面で明示的に操作したときだけです）。
        </p>
      </div>
    </main>
  );
}
