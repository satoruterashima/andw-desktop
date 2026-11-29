# 技術設計 — ANDW Architecture v0.1

## 現行の技術構成
`package.json` と設計判断（[ADR](14_ADR.md)）に基づく構成です。

| 領域 | 採用 | 備考 |
|---|---|---|
| アプリ基盤 | Electron（Windows先行）＋ React ＋ TypeScript ＋ Vite | ADR-010 |
| UIスタイル | CSS Custom Properties＋プレーンCSS（`--andw-*` トークン） | Tailwind CSS は採用していない（ADR-013、ADR-017） |
| Markdown | unified ＋ remark-parse ＋ remark-gfm でmdastを作り、自前のReactレンダラで描画 | 生HTMLは解釈しない（ADR-015） |
| YAML Frontmatter | `yaml` パッケージで安全に解析 | [06_ANDW_SPEC.md](06_ANDW_SPEC.md)、ADR-016 |
| Mermaid | `mermaid` を `securityLevel: 'strict'` で、隔離したsandbox iframe内で描画 | ADR-019、ADR-021、ADR-022 |
| ファイル監視 | Node標準の再帰 `fs.watch`（読み取り専用）＋全体再走査 | ADR-036。Chokidarは使っていない |
| 検索・索引 | メモリ上の索引（SQLiteは使っていない） | 正本ではない |
| PDF | Electron `webContents.printToPDF()` ＋ 印刷用CSS | [07_RENDER_EXPORT.md](07_RENDER_EXPORT.md) |
| HTML出力 | 静的HTML＋アセットフォルダ（オンライン依存なし） | 同上 |
| 同梱フォント | BIZ UDPGothic（サブセット）、JetBrains Mono NL | ライセンスは `THIRD_PARTY_LICENSES.md` |
| テスト | Vitest（単体）、Playwright＋Electron（E2E） | CIはtypecheckと単体のみ |

実装時に採用しなかった候補（Tailwind CSS、Shiki、Chokidar、SQLite）は、導入していません。将来導入する場合は計測や要件に基づいて決めます。

## コンポーネント
```mermaid
flowchart TD
  Folder[Local folders / Markdown] --> Scanner[Folder Scanner]
  Scanner --> Registry[Workspace & Project Registry]
  Folder --> Watcher[File Watcher]
  Watcher --> Registry
  Registry --> Parser[Markdown / ANDW Parser]
  Parser --> Model[Document Model / AST]
  Model --> Screen[Interactive Screen Renderer]
  Model --> Print[Print Renderer]
  Print --> PDF[PDF Export]
  Print --> HTML[Static HTML Export]
  Registry --> Index[Optional Local Search Index]
  Tokens[Theme Tokens + Scoped CSS] --> Screen
  Motion[Motion Preferences] --> Screen
```

## データの原本と責任分担
| データ | 正本 | 責任 |
|---|---|---|
| `.md`等の文書 | ユーザーの実ファイル | 通常の閲覧は読み取りのみ |
| ANDW.md | 各Project/Workspaceルート | Project/文書対応を明示 |
| 検索/分類キャッシュ | ANDWローカルの再構築可能データ | 正本ではない |
| テーマ設定 | ANDWアプリ設定 | 文書変更と独立 |
| Git履歴 | Gitリポジトリ | 既存Gitに追記しない |
| ローカル履歴 | ANDW専用アプリデータ | 既定オフ。有効化したフォルダのみ |

## Electronプロセス境界
Mainがファイルアクセス・dialog・印刷を担当し、preloadは型付き最小APIだけを公開。RendererにNode.js APIを直接渡さない。Markdown/図表/テーマは非信頼入力であり、描画と実行権限を分離。Rendererは `file://` ではなく独自スキーム（`andw-app://bundle/`）で配信し、CSPをレスポンスヘッダで付与する（ADR-014）。

## インデックスを正本にしない
起動時フルスキャン（上限・除外設定）、起動中差分監視、スリープ復帰や監視エラー後に再照合。監視イベントの取りこぼしを想定して設計する。

## ライセンスと将来性
採用しているOSS・フォントのライセンスは `THIRD_PARTY_LICENSES.md` にまとめています。Google Drive APIは現段階で使用しません（[09_GOOGLE_DRIVE_FUTURE.md](09_GOOGLE_DRIVE_FUTURE.md)）。
