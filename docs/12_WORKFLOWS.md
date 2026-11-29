# ANDW — 視覚的なワークフロー集

> Mermaidを描画できない環境では、この文書内のフロー説明を参照。図は**設計上の想定フロー**です（§5は将来構想で未実装）。

## 1. 初回セットアップ
```mermaid
flowchart TD
  A[ANDWを起動] --> B[フォルダを選択]
  B --> C{ANDW.mdあり?}
  C -->|No| D[Quick Viewで閲覧]
  D --> E[概要でANDWで初期設定、またはAIへの指示をコピー]
  E --> F[ANDWが確認付きでANDW.mdを新規作成、またはAIエージェントが構造を調査]
  F --> G[ANDW.mdを作成。視覚資料はAI指示で追加]
  G --> H[ANDWがスキーマ検証]
  C -->|Yes| H
  H --> I{Valid?}
  I -->|Yes| J[文書Workspaceを表示]
  I -->|No| K[安全な閲覧と警告]
```

## 2. AI更新 → 自動表示
```mermaid
sequenceDiagram
  participant A as AI agent
  participant F as Local files
  participant W as ANDW watcher
  participant V as Document viewer
  A->>F: Markdownを保存
  F-->>W: change event
  W->>W: debounce / path validation
  W->>F: 最新版を再読込
  W->>W: parse / sanitize
  W-->>V: diff/update
  V-->>V: visible stateを更新
```

## 3. 文書レンダリングと出力
```mermaid
flowchart LR
  M[Markdown] --> P[Safe Parser]
  P --> A[Document AST]
  A --> V[Screen UI]
  A --> R[Print Layout]
  R --> D[PDF]
  R --> H[Static HTML]
```

## 4. 版の復元
```mermaid
flowchart TD
  A[過去の版を選択] --> B[現在版との差分を確認]
  B --> C{復元を承認?}
  C -->|No| D[キャンセル]
  C -->|Yes| E[現行版を退避]
  E --> F[競合・書込権限を確認]
  F --> G{安全に更新できる?}
  G -->|No| H[操作停止と警告]
  G -->|Yes| I[原子的に保存]
  I --> J[内容検証と履歴更新]
```

## 5. 将来のDrive共有（P3、未実装）
```mermaid
flowchart LR
  L[ANDW local document] --> S[Google Drive for desktop sync]
  S <--> D[User Google Drive]
  D <--> T[Team member]
  T --> R[Comments / Review]
  R --> C{Conflict check}
  C -->|No conflict| L
  C -->|Conflict| M[Diff / Manual merge]
```

## 6. 図と文章の整合規則
- 図は「どこからどこへ」「誰が何をするか」を表し、同じページで文章でも説明する。
- 未確認の処理を確定事項として描かない。必要なら「予定/推定/要確認」を明記する。
- 外部サービス・秘密情報は図に埋め込まない。
- 実装変更で図と本文が異なったら双方を更新する。

## 7. ANDW.md設定（概要画面）のコピーフロー
```mermaid
sequenceDiagram
  participant U as 利用者
  participant R as 概要画面（renderer）
  participant M as Main
  participant A as AIエージェント
  U->>R: 「…指示をコピー」を押す（押した時だけ）
  R->>M: rootId・targetId・表示中の状態
  M->>M: ルート内で対象を再解決し、ANDW.mdの状態を読み直す（読取専用）
  alt 状態が食い違う／参照不可
    M-->>R: コピーしない（理由を表示・表示を更新）
  else 一致
    M-->>R: クリップボードへコピー（新規／更新案／修正案）
  end
  U->>A: 指示を貼り付ける（ここで初めて作業が始まる）
  A->>A: 対象内だけで作業（新規は排他的作成、更新案・修正案は書込みなし）
```

## 8. ANDWで初期設定（ANDW.mdの新規作成）
```mermaid
sequenceDiagram
  participant U as 利用者
  participant R as ウィザード（renderer）
  participant M as Main
  participant D as ユーザーフォルダ
  U->>R: 概要で「ANDWで初期設定」→ ①基本情報 → ②文書登録
  R->>M: setupPrepare（rootId・targetId・画面の状態・ドラフト）
  M->>M: 状態を読み直し／ドラフト検証／本文生成→parseで逆検証／経路検査／文書の実在確認
  M-->>R: 実際の絶対保存先・全文・SHA-256・使い捨てトークン（書込みなし）
  U->>R: ③最終確認で「ANDW.mdを作成」を押す（押した時だけ）
  R->>M: setupCommit（rootId・トークン・見せた本文のSHA-256）
  M->>M: トークン再検証（window・root・期限・1回限り）／状態とfingerprintの再照合
  M->>D: 経路検査 → 保存先フォルダを固定 → 再検査 → ANDW.mdを排他的に新規作成
  M->>D: 読み直して検証（バイト列・SHA-256・実保存先・v1として有効）
  M-->>R: 成功（最新snapshot）／既存・権限不足・stale・切替・失効・検証失敗を区別して失敗
```

## 9. 未登録のMarkdownをANDW.mdへ追加
```mermaid
sequenceDiagram
  participant U as 利用者
  participant R as 文書画面／ウィザード（renderer）
  participant M as Main
  participant D as ユーザーフォルダ
  participant B as アプリのデータ領域
  U->>R: 未登録の文書を開く → 案内ボタンを押す
  R->>R: 状態を出し分け（ANDW.mdなし／未登録／使えない）、対象とパスを固定してウィザードを開く
  U->>R: ②追加する文書を選ぶ（ID・roleを確認）→ ③確認へ
  R->>M: setupAddPrepare（rootId・targetId・画面の状態・追加する{id, role, path}）
  M->>M: 状態を読み直し／所属が1つのProjectか／文書の実在・重複／原本を読む／挿入のみの編集を計算して逆検証
  M-->>R: 保存先・差分・変更後の全文・原本と変更後のSHA-256・控えの場所・トークン（書込みなし）
  U->>R: 「ANDW.mdに追加」を押す（押した時だけ）
  R->>M: setupAddCommit（rootId・トークン・両SHA-256）
  M->>D: 経路検査 → 保存先を固定 → 原本を再読込（SHA一致）
  M->>B: 原本の控えを書込み・読み戻し
  M->>D: 同じフォルダに一時ファイル（同一アクセス権）→ 直前の再読込 → rename → 読み戻し検証
  M-->>R: 成功（最新snapshot）／stale・重複・権限不足・切替・書式非対応・検証失敗を区別して失敗（changedを明示）
```
