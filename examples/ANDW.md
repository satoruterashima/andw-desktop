---
andw_version: 1
type: project
id: andw
name: ANDW
documents:
  - id: product-requirements
    role: requirements
    path: docs/01_PRODUCT_REQUIREMENTS.md
  - id: roadmap
    role: plan
    path: docs/02_SCOPE_ROADMAP.md
  - id: architecture
    role: architecture
    path: docs/03_ARCHITECTURE.md
  - id: ui-design
    role: design
    path: docs/04_VISUAL_DESIGN.md
  - id: motion-theme
    role: design
    path: docs/05_THEME_MOTION.md
  - id: andw-spec
    role: specification
    path: docs/06_ANDW_SPEC.md
  - id: rendering
    role: specification
    path: docs/07_RENDER_EXPORT.md
  - id: history
    role: specification
    path: docs/08_FILE_INDEX_HISTORY.md
  - id: cloud-collaboration
    role: plan
    path: docs/09_GOOGLE_DRIVE_FUTURE.md
  - id: security
    role: security
    path: docs/10_SECURITY_PRIVACY.md
  - id: test-plan
    role: testing
    path: docs/11_QA_ACCEPTANCE.md
  - id: workflows
    role: workflow
    path: docs/12_WORKFLOWS.md
  - id: decisions
    role: decision
    path: docs/14_ADR.md
  - id: visual-standard
    role: specification
    path: docs/15_AGENT_VISUAL_DOC_STANDARD.md
---
# ANDW（アンドゥ）

AIが作成したMarkdownドキュメントを、人間にとって理解しやすい上質なアプリUIに変換し、無料で表示・履歴管理・PDF/HTML出力まで提供するドキュメント特化型アプリ。

- 初期: Windowsデスクトップ、ローカルファースト、手元のファイルを正本として扱う。
- 最大の差別化: 読みやすく美しい仕様書ビュー、カスタムCSS/テーマ、ゲームUIに学んだ上質なモーション（OFF可）。
- 外部AI API・専用クラウドサーバーへの依存なし。Google Drive連携・共同編集は将来の任意機能。

## この例について

このファイルは、ANDW 自身の文書一式を `type: project` の ANDW.md として書いた例です。

- `documents` の `path` は、この ANDW.md があるフォルダからの相対パスです。登録した文書の実体は、リポジトリ直下の `docs/` にあります。
- そのため、`examples/` フォルダだけを ANDW で開くと、登録した文書はすべて「見つかりません」と表示されます。登録した文書が、開いたフォルダの中に無い場合の表示例として、この状態のままにしています。
- 登録した文書がすべて表示される例は [examples/workspace/](workspace/ANDW.md) です。`examples/workspace/` を ANDW で開くと、Workspace と、その中の Example Project（要件定義とワークフロー図。どちらも架空のデータ）が表示されます。

## 製品の資料

詳細は [製品要件](../docs/01_PRODUCT_REQUIREMENTS.md)・[主要ワークフロー](../docs/12_WORKFLOWS.md)・[ANDW.md の仕様](../docs/06_ANDW_SPEC.md)を参照。

これらはリポジトリ直下の `docs/` へのリンクです。GitHub 上ではそのまま開けます。`examples/` を ANDW で開いた場合は、開いたフォルダの外を指すため、ANDW はリンクを開かずに理由を表示します。
