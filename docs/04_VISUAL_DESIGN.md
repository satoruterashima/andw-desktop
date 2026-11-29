# 画面設計・ビジュアル品質基準 v0.1

## 原則
ANDWは「ドキュメントが主役」のプロフェッショナルツール。ゲームUIから**操作への反応・視線誘導・気持ちよい遷移**を学ぶが、読書中の不要な動きは排除する。見た目は後付けにしない。

## レイアウト
```mermaid
flowchart LR
  Sidebar[Workspace / Project / Documents] --> Doc[Main Document Canvas]
  Doc --> Details[TOC / Metadata / Related Docs]
  Doc --> Toolbar[View, Theme, History, Export]
```

- **トップバー**: アプリ名、開いているWorkspace、文書検索、テーマ、エクスポート。
- **左パネル**: Workspace / Project切替、文書種別による論理ツリー／実フォルダツリー切替。
- **中央**: 文書を読みやすい行幅・余白で表示。表、コード、Mermaid、注釈、各文書専用カード。
- **右パネル**: 目次、文書情報、要件ID一覧、更新情報。狭い画面では折畳可能。
- **空状態**: 最初のフォルダ選択とセットアッププロンプトコピーを明確にする。

## 画面一覧
| ID | 画面 | 主な状態 |
|---|---|---|
| V-01 | Welcome / Open Folder | 未登録・最近のフォルダ・Quick View |
| V-02 | Workspace Explorer | 複数Project一覧、Project選択 |
| V-03 | Document Reader | 標準Markdown・目次・検索・リンク・図 |
| V-04 | Specification Reader | requirements、design、API、testingの文書専用表示 |
| V-05 | Export Preview | PDF/HTML、ページ設定、印刷レイアウト |
| V-06 | テーマ設定 | 標準4テーマの選択と保存。CSSインポート・ライブプレビュー・復旧は**将来対象**（MVP対象外） |
| V-07 | Settings / Motion | OSに従う・ON・OFFと演出強度 |
| V-08（P2） | History & Diff | バージョン選択・差分・復元確認 |

## 標準テーマ方針
- **Dark**（`codex-ice-dark`）: 鋼青のアクセント。コード・図を見やすく。既定。
- **Light**（`codex-ice-light`）: 明るい無彩色の下地。日中・提出資料向け。
- **Blueprint**（`blueprint-dark`）: 青焼きの方眼と黄色の印。設計資料向け。
- **Paper**（`newsprint-light`）: 白黒＋赤1色、太い罫と極太ゴシック。
- 括弧内はテーマの内部IDです（設定ファイルや仕様で使われる識別子で、表示名ではありません）。
- 他の6テーマ（developer-dark / editorial-light / codex-ember-dark / codex-ember-light / codex-lichen-dark / sumi-light）は将来の任意ダウンロード拡張として保全。MVPの選択画面には出さない（[ADR-044](14_ADR.md)）。
- **Print**: 背景、影、演出を排除した出力用テーマ。スクリーンテーマとは独立させる。

## デザイントークンの例（暫定）
```css
:root {
  --andw-bg: #111822;
  --andw-surface: #1c2734;
  --andw-text: #e9edf3;
  --andw-accent: #72cdb7;
  --andw-border: #344353;
  --andw-radius-lg: 14px;
  --andw-content-max: 880px;
}
```
最終配色・タイポグラフィ・アイコン・動作速度は実装の画面検証で調整し、変数名はTheme API v1として固定する前にレビューする。

## 文書種別別ビュー
- **requirements**: 要件ID、重要度、受入条件、章ナビゲーション。
- **architecture/design**: Mermaid構成図、コンポーネント見出し、参照リンク。
- **specification**: 表・定義一覧・コード例。
- **testing**: 項目・結果・一覧テーブル。ただしPASS/FAILは明記された事実のみ表示。
- **workflow**: フロー図を中心に、手順説明と凡例を併記。図のみで意味を伝えない。
- **other**: 読みやすい汎用ビューへフォールバック。

## 最初から評価すべき視覚品質
- 日本語5,000文字の長文でも目が疲れない / 行幅・段落間隔を実機確認。
- 折りたたみ・強調・検索結果が視線の流れを阻害しない。
- ドラッグ/スクロール/ペイン切替が引っかからない。
- コントラストとキーボードフォーカスが明確。
- アニメーションOFFでも操作対象と状態が失われない。
- PDF化後も折返し、改ページ、表、図の判読性が保たれる。

## 現状の記録
既定テーマはDark、演出強度は「標準」で確定しています。浮動Dockの重なりと設定画面の下端切れは既知の未修正事項です。MVPの最終受入とリリースは未実施です（[11_QA_ACCEPTANCE.md](11_QA_ACCEPTANCE.md)）。
