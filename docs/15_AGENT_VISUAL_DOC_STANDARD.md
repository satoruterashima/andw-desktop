# AIエージェントが生成する「視覚的な文書」の共通規格 v0.1

## 目的
ANDWで表示するために、AIエージェントが**意味の分かるMermaid図と説明文**を併せて用意する。HTML/SVG/PDF画像を毎回AIに直接生成させず、Markdownを原本にしてANDWがレンダリングする。

## 最低限用意したい文書（根拠がある場合）
| 文書 | 必要な内容 | Mermaid種別 | 文書role |
|---|---|---|---|
| `docs/andw/visuals/overview.md` | 機能・構成要素と責任範囲 | flowchart | overview |
| `docs/andw/visuals/workflow.md` | 主な業務/ユーザー操作の開始→分岐→終了 | flowchart | workflow |
| `docs/andw/visuals/architecture.md` | システム境界、外部依存、保存先 | flowchart | architecture |
| `docs/andw/visuals/sequence.md` | 典型的な処理の時系列・責務 | sequenceDiagram | workflow |
| `docs/andw/visuals/states.md` | 状態遷移が必要な場面のみ | stateDiagram-v2 | design |

- **根拠が無い図は作らない**。名称だけからアーキテクチャを想像しない。
- 最初は重要な1〜3図に絞る（必要なら最大4図）。明確な主要フローが1つしかない場合は1図のみでもよい。大規模Workspaceでは、深掘りを1実行につき3 Project程度までに制限し、トークン消費を抑える。
- 図だけではなく `目的 / 対象範囲 / 手順説明 / 例外・不明点 / 参照ファイル` を文章で記載する。
- ソースを明記（例: `README.md`, `docs/requirements.md`, `src/handlers/*`）。秘密情報の値やユーザー情報を引用しない。
- 確認済み・推定・要確認の区別を本文に明記。推定は図の破線またはノートでも示せるが、明示的な注記が必須。
- 非アニメーションで判読できること。PDFへ出力しても図の幅・ラベルが切れない大きさで構成する。

## 良いワークフロー例
```mermaid
flowchart TD
  A[文書を開く] --> B{ANDW.mdがある?}
  B -->|Yes| C[文書roleで表示]
  B -->|No| D[Quick Viewで表示]
  C --> E[プレビュー]
  D --> E
  E --> F[PDF出力]
```

説明: (1) ユーザーがフォルダを開き、(2) ANDW.mdがある場合はroleから文書ビューを決定し、ない場合はQuick Viewを利用する。(3) 表示した文書をプレビューし、PDFへ出力する。

## 図の品質チェック
1. Mermaid構文が実際にパースできる。
2. 図のノード・矢印が文章の説明と整合している。
3. 長いラベルは短く分割し、詳細説明は本文に記載する。
4. 根拠ファイルが実在し、引用される名称が一致している。
5. 手動で図の可読性を確認。図はセキュアな設定でレンダリング。
6. 生成した視覚文書をANDW.mdの`documents`に登録する（roleと相対path。[06_ANDW_SPEC.md](06_ANDW_SPEC.md)）。

## 禁止すること
- Mermaidで任意JSやURLクリックを実装しない。
- 未確認のテストをPASSとして描かない。
- 存在しないAPI・状態・業務フローを作らない。
- 既存の設計書・コード・READMEを上書きしない。
