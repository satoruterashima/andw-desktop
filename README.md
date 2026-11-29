# ANDW

**AIが書いたMarkdownを、美しく読むためのデスクトップアプリ。**

[English](README.en.md)

ANDW（アンドゥ）は、プロジェクトのドキュメント（Markdown）を開いて、読みやすく表示することに特化したデスクトップアプリです。汎用のエディタや IDE、タスク管理ツールではありません。通常の閲覧・表示・出力では、元の Markdown ファイルを読み取るだけで変更しません。ファイルへの書き込みが起きるのは、利用者が確認画面で明示的に操作したときだけです（`ANDW.md` の新規作成、既存の `ANDW.md` への文書の追記、過去の版からの**文書の復元**）。復元は、選んだ Markdown ファイルそのものを置き換えます。

> **状態: v0.1.0（初期バージョン）。** 対象は Windows 11 x64 のみです。ビルド済みの配布物（ZIP・インストーラー）は**提供していません**。ソースコードからビルドして利用します。

## 特徴

- **Markdown を読みやすく表示**: GitHub 風の表（GFM）、コード、長い日本語の文章を表示します。
- **Mermaid 図**: コードブロックの Mermaid を、隔離した環境で図として描画します。描画に失敗した場合は元のコードを表示します。
- **4 つのテーマ**: Dark（既定）／Light／Blueprint／Paper。アニメーションは設定でオフにできます（OS の「動きを減らす」設定にも従えます）。
- **PDF / HTML 出力**: 表示中の文書を、A4 の PDF、または静的 HTML（`<名前>.html` と、画像・図を入れた `<名前>_assets/` フォルダの組）として書き出せます。HTML はオフラインで閲覧できますが、HTML ファイル単体では完結せず、アセットフォルダと一緒に扱う必要があります。
- **`ANDW.md` による文書整理**: フォルダ内のドキュメントを、役割（要件・設計・仕様など）ごとに整理するためのメタ情報ファイルです。仕様は [docs/06_ANDW_SPEC.md](docs/06_ANDW_SPEC.md)、スキーマは [schema/andw-v1.schema.json](schema/andw-v1.schema.json)、例は [examples/](examples/) にあります。`ANDW.md` が無いフォルダも、そのまま閲覧できます。
- **ファイルの変更を反映**: 開いているフォルダの変更を検知して、表示を更新します。
- **履歴・差分・復元**: Git のコミット履歴の閲覧と版間の差分、フォルダごとに有効化するローカルのスナップショットに対応しています。過去の版への復元は、確認のうえで現在の Markdown ファイルを書き換えます（復元前の内容は、アプリのデータ領域に退避します）。
- **安全側の設計**: Markdown 内の生 HTML や任意のスクリプトは実行しません。詳細は [docs/10_SECURITY_PRIVACY.md](docs/10_SECURITY_PRIVACY.md) を参照してください。

## 動作要件

| 項目 | 内容 |
| --- | --- |
| OS | Windows 11 **x64**（Windows 10・ARM64 は公式サポート対象外） |
| Node.js | 22（CI で使用しているバージョン） |
| パッケージ管理 | npm（Electron などの依存は `npm ci` で取得します） |
| E2E テスト（任意） | Python と PyMuPDF（`fonts` と `pdf-boundary` の両テストで必要） |

## ソースから起動する

このファイルのあるフォルダ（リポジトリのルート）で、PowerShell を開いて実行します。

```powershell
npm ci
npm start
```

`npm start` はビルドしてから起動します。

## 開発・テスト用コマンド

| コマンド | 内容 |
| --- | --- |
| `npm run typecheck` | 型チェック |
| `npm test` | 単体テスト（Vitest） |
| `npm run build` | ビルド |
| `npm run test:e2e` | E2E テスト（Playwright + Electron。実際にウィンドウを開きます）。`fonts` と `pdf-boundary` のテストは Python と PyMuPDF が必要です |

CI（GitHub Actions）で実行しているのは、型チェックと単体テストです。E2E テストは Windows 上でローカルに実行します。

## 使い方（概要）

1. アプリを起動し、ドキュメントの入ったフォルダを開きます。
2. フォルダ内の Markdown が表示されます。`ANDW.md` があれば、文書が役割ごとに整理されます。
3. テーマの切り替えとアニメーションのオン／オフは設定から行えます。
4. PDF／HTML の書き出しは、文書の表示画面の「出力」から行います（`Ctrl+P` で印刷プレビューを開けます）。

## データの保存場所

設定・メタデータ（カテゴリやタグ）・ローカルの履歴・復元前の退避は、Windows のアプリデータ領域（Electron の `userData`）に保存されます。ソースを置いたフォルダには保存されません。**これらは暗号化されません**。完全に削除する場合は、そのデータフォルダも削除してください。

## 既知の制限

- 対応は Windows 11 x64 のみです。macOS・Linux・Windows 10・ARM64 は対応していません。
- ビルド済み配布物・インストーラー・コード署名・自動アップデートは提供していません（今後の提供も約束していません）。更新は手動です。
- 初期バージョンのため、機能や画面は予告なく変わることがあります。
- 利用者独自の CSS によるテーマ、Google Drive 連携などは**未実装**です（構想は [docs/09_GOOGLE_DRIVE_FUTURE.md](docs/09_GOOGLE_DRIVE_FUTURE.md) にあります）。
- 日本語の表示用に BIZ UDPGothic（サブセット）、コード表示用に JetBrains Mono NL を同梱しています。

## ドキュメント

詳細な設計・仕様は日本語で、[docs/](docs/) にあります。

| ファイル | 内容 |
| --- | --- |
| [01_PRODUCT_REQUIREMENTS](docs/01_PRODUCT_REQUIREMENTS.md) | 製品要件 |
| [02_SCOPE_ROADMAP](docs/02_SCOPE_ROADMAP.md) | スコープとロードマップ |
| [03_ARCHITECTURE](docs/03_ARCHITECTURE.md) | 技術構成 |
| [04_VISUAL_DESIGN](docs/04_VISUAL_DESIGN.md) | 画面設計 |
| [05_THEME_MOTION](docs/05_THEME_MOTION.md) | テーマとモーション |
| [06_ANDW_SPEC](docs/06_ANDW_SPEC.md) | ANDW.md の規格 |
| [07_RENDER_EXPORT](docs/07_RENDER_EXPORT.md) | 表示と PDF／HTML 出力 |
| [08_FILE_INDEX_HISTORY](docs/08_FILE_INDEX_HISTORY.md) | ファイル監視と履歴 |
| [09_GOOGLE_DRIVE_FUTURE](docs/09_GOOGLE_DRIVE_FUTURE.md) | 将来構想（未実装） |
| [10_SECURITY_PRIVACY](docs/10_SECURITY_PRIVACY.md) | セキュリティとプライバシー |
| [11_QA_ACCEPTANCE](docs/11_QA_ACCEPTANCE.md) | 受入試験計画 |
| [12_WORKFLOWS](docs/12_WORKFLOWS.md) | ワークフロー図 |
| [14_ADR](docs/14_ADR.md) | 設計判断の記録 |
| [15_AGENT_VISUAL_DOC_STANDARD](docs/15_AGENT_VISUAL_DOC_STANDARD.md) | AI エージェント向けの視覚文書の規格 |

## ライセンス

ANDW 本体は **MIT License** です（[LICENSE](LICENSE)、`Copyright (c) 2026 SATO Works`）。MIT が及ぶのは、ANDW の権利者がこのライセンスで許諾できる部分です。

同梱しているフォント（SIL Open Font License 1.1）、npm の依存パッケージ、Electron／Chromium は、**それぞれのライセンスが適用されます**。一覧は [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) を参照してください。

## 問い合わせ・貢献

- 不具合・提案: [GitHub の Issues](https://github.com/satoruterashima/andw-desktop/issues)（[CONTRIBUTING.md](CONTRIBUTING.md) を参照）。
- **セキュリティ上の問題は Issue に書かないでください**。[SECURITY.md](SECURITY.md) を参照してください。
- Pull Request は歓迎しますが、自動ではマージしません。提出された変更はメンテナーが審査したうえで反映します。貢献者のクレジットを尊重します（方法は [CONTRIBUTING.md](CONTRIBUTING.md) を参照）。
