# ANDW.md 規格 v1 — Workspace / Project定義

## 1. ファイルとスコープ
- 定義ファイル名は **`ANDW.md`**。`project.md` は採用しない。
- ルートに置き、YAML Frontmatter `andw_version: 1` と `type: workspace | project` で意味を決める。
- Markdown本文は人間に読める入口。Frontmatterだけを機械的な索引の正本として扱う。
- **Workspace**は子Projectの明示的リスト、**Project**は文書の明示的リストを持つ。
- ANDW.md未作成時はQuick Viewで閲覧可能。Project/文書役割の分類はしない。

## 2. Workspaceの例
```yaml
---
andw_version: 1
type: workspace
name: Example Workspace
projects:
  - id: alpha
    path: "./Project Alpha"
  - id: beta
    path: "./Project Beta"
---
```
`projects[].path` はWorkspaceのANDW.mdからの相対**ディレクトリ**。子ProjectのANDW.mdを読み、その`id`とWorkspace登録IDが一致するか確認する。

## 3. Projectの例
```yaml
---
andw_version: 1
type: project
id: alpha
name: Project Alpha
documents:
  - id: req
    role: requirements
    path: docs/requirements.md
  - id: flow
    role: workflow
    path: docs/andw/visuals/workflow.md
  - id: test
    role: testing
    path: docs/tests.md
---
```
`documents[].path` はProjectのANDW.mdからの相対**ファイル**。v1ではディレクトリやglobは登録しない（曖昧さと実装コストを避ける）。複数のIssue等は個々のファイルを列挙、またはQuick Viewで表示する。

## 4. 標準role
`overview`, `requirements`, `architecture`, `design`, `specification`, `workflow`, `api`, `testing`, `manual`, `plan`, `security`, `decision`, `other`。必要な文書がない場合は無理に生成しない。

## 5. 入力契約（v1）
- `andw_version`: 整数 `1` 必須。
- `type`: `workspace` / `project` 必須。
- `name`: 非空の表示名 必須。
- Projectだけ `id` / `documents` 必須。Workspaceだけ `projects` 必須。
- `id`: 識別子として英小文字/数字/ハイフン、先頭は英数字。Project内で文書id重複禁止。
- `.md`以外のMarkdown系拡張はv1定義ファイルでは対象外、表示のQuick Viewは別に対応可。
- `path`: 相対パス、実在チェック、正規化、ルート外拒否、絶対パス/UNC/URL/`..`要素を拒否。リンク解決後も選択ルートを出ないこと。
- 先頭のFrontmatterが不正・スキーマ未知・重複IDの場合は警告付きの安全なフォールバック表示。勝手な修正はしない（構造エラーは定義全体を無効にしてQuick Viewへ、個別の`path`の不正は該当項目のみ「読み込み拒否」として警告。[ADR-016](14_ADR.md)）。
- 未登録の新しいファイルは物理ツリーには表示するが、役割別ツリーには追加しない。UIから再登録手順を案内する。

## 6. 更新規則
- 人間またはAIエージェントが明示的にANDW.mdを更新する。ANDW本体は、利用者が確認画面で操作した場合（§9・§10）を除き、ANDW.mdを自動更新しない。
- 外部変更をファイル監視し、構文検査がPASSなら表示側の索引を更新。FAILなら前回の正しい表示を維持し警告する。
- 同名のANDW.mdが既にあればセットアップエージェントは上書きせず停止・差分提案。

## 7. 外部形式
- スキーマは [`schema/andw-v1.schema.json`](../schema/andw-v1.schema.json)。JSON SchemaはYAML Frontmatterを安全にパースしたあとのJSON相当データに対して適用する。
- YAMLの別名/アンカーやオブジェクトの複雑な型は初期仕様では禁止してよい。
- v2以降は互換性試験と移行手順を作る。未対応版を暗黙解釈しない。
- 例は [`examples/`](../examples/) にある。

## 8. 概要画面の「ANDW.md設定」
- 開いているルートと、Workspaceに**登録された**各Projectの、ANDW.mdの状態を一覧する（未登録のサブフォルダはProjectとして扱わない。単独Projectは1行）。ANDW.mdの有無と形式だけを見る状態で、文書の欠損とは別。
- 状態: **設定済み**（存在し有効）／**未設定**（フォルダはあるがANDW.mdなし）／**要確認**（YAML不正・未知バージョン・type/id不一致・サイズ超過・読取不可）／**参照不可**（フォルダ不在・ルート外・リンク境界違反）。
- 操作: 未設定=「ANDWで初期設定」（§9）＋「AIへのセットアップ指示をコピー」、設定済み=「更新案の作成指示をコピー」（新規作成ボタンなし）、要確認=「修正案の作成指示をコピー」（新規作成は禁止）、参照不可=不可（理由を表示）。ANDW本体が書くのは§9の新規作成の1ファイルと§10の追加だけで、それ以外にANDW.mdを変更しない。コピーした指示は貼り付けられて初めてエージェントが作業する。
- 指示は対象（種別・ルート相対のフォルダ・ANDW.mdのパス）に限定され、絶対パス・ファイル本文・環境変数は含まない。対象名などの値は1行のデータとして引用し、規則文を変更できない。新規は排他的な作成（既存があれば停止）、更新案・修正案は書込みなし。
- コピーはMainが最新状態を読み直して判定し、画面の状態と食い違えば何もコピーしない（表示を更新）。

## 9. ANDWで初期設定（ANDW.mdの新規作成、ADR-047）
- 対象: 開いているルート自身（Quick Viewの未設定）／Workspaceに登録済みで未設定のProject。未登録サブフォルダ・設定済み・要確認・参照不可は対象外。
- 3画面: ①基本情報（種類 Project / Workspace、表示名、Project ID。登録済みProjectはtype: project・登録済みIDに固定）→ ②文書登録（実在する .md のみ。選んだものだけ `documents` に登録、roleの既定は `other`。Workspaceは `projects: []` を明示し、文書は登録しない）→ ③最終確認（実際の絶対保存先・`ANDW.md` 固定・全文・「作成するファイルは1件」・既存は変更しない旨）。「ANDW.mdを作成」を押すまで何も書かない。
- 生成する定義はANDW.md v1: Project = `andw_version: 1 / type: project / id / name / documents`、Workspace = `andw_version: 1 / type: workspace / name / projects: []`。IDは検証し、不正値は変換せず拒否。パスは定義ファイルからの正規の相対形式（`./`・`..`・絶対・ドライブ・URL・glob・予約名・非 .md・ANDW.md自身は拒否）。本文はタイトルと選択文書へのリンクのみ。
- 書込み: Mainが（rootId, targetId）から保存先を解決し、`ANDW.md` を排他的に1件だけ作成。作成後に読み直して検証し、確認できたものだけを「設定済み」と表示する。結果は 作成成功／既存あり／権限不足／stale／フォルダ切替／参照不可／トークン失効・使用済み・不一致／固定不可／検証失敗 を区別して返す。
- 対応OS: アプリ内作成は**Windowsのみ**（保存先フォルダを安全に固定できるため）。それ以外のOSでは、Mainが作成を拒否し、UIは作成ボタンを出さず案内する。閲覧・ANDW.mdの読込み・AIへの指示のコピーは全OSで使える。
- 失敗結果は「作ったか」を明示する: `created: false`（何も作っていない）／`true`（作った。自動削除しない・実パスを表示）／`'unknown'`（結果不明。対象のANDW.mdを確認）。作成後の副次的な問題（監視の再開失敗など）は成功に付く警告であり、成功を失敗にしない。

## 10. 未登録のMarkdownをANDW.mdへ追加（ADR-049）
- 入口: 文書画面の、カテゴリ・タグの代わりの案内。**実際の状態**に応じて、①ANDW.mdなし（Quick View）→ クリックで新規作成ウィザード（開いている文書を選択済み） ②有効なProjectに未登録 → クリックで「ANDW.mdに文書を追加」 ③使えない（定義が要確認・参照不可／Workspace直下／所属不明・複数）→ ボタンなしで理由を表示。ボタンはキーボード（Tab・Enter・Space）で操作できる。
- 追加モード（同じ3画面）: ①対象の確認（Project名・ID・登録済みの件数は保持）→ ②追加する文書（未登録でそのProjectに属する.mdのみ。文書IDとroleは確認・変更、既存のIDとの重複は拒否）→ ③最終確認（実際の保存先・変更前との差分・変更後の全文・原本と変更後のSHA-256・変更前の控えの保存先。押すまで何も書かない）。
- 編集は`documents`への**挿入のみ**。コメント・他のキー・引用符・改行・BOM・本文は変更しない。安全に挿入できない書式（フロースタイルの非空リスト等）は理由を示し、手動編集を促す。
- Workspace: 文書のフォルダを含む**登録済みProjectがちょうど1つ**のときだけ、そのProjectのANDW.mdに追加。Workspace本体・別Project・所属が曖昧な文書には追加しない。
- 追加後の登録（id・role・path）は通常のANDW.md v1の定義であり、以降のカテゴリ・タグは既存の整理画面で編集する（カテゴリ・タグはアプリのデータ領域に保存し、Markdown・ANDW.mdは書き換えない。ADR-024）。
