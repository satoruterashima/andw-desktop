# 文書ビューア 表示仕様（架空サンプル）

> 本書はANDWの表示確認用に用意した**架空の仕様書**です。実在の製品・顧客とは関係ありません。

## 1. 目的と範囲

AIエージェントが生成したMarkdownを、レビュー担当者が短時間で理解できる形に整えて表示する。対象は要件定義書・設計書・テスト計画書など、**日本語の長文**と表・コードが混在する文書である。関連する[長文の要件定義](longform.md#3-非機能要件)も参照すること。

## 2. 用語

| 用語 | 意味 | 備考 |
|---|---|---|
| Workspace | 複数のProjectを束ねる単位 | `type: workspace` |
| Project | 文書群とその役割を定義する単位 | `type: project` |
| Quick View | ANDW.mdなしで閲覧する簡易表示 | 役割分類なし |
| role | 文書の種類（要件定義、設計など） | 13種類 |

## 3. 表示の流れ

```mermaid
flowchart TD
  A[フォルダを開く] --> B{ANDW.mdあり?}
  B -->|Yes| C[役割別に表示]
  B -->|No| D[Quick View]
```

図の説明: フォルダを開き、ANDW.mdがあれば役割別、なければQuick Viewで表示する（設計上の想定）。

### 3.1 設定例

```yaml
motion:
  mode: system   # system | on | off
  intensity: normal
```

```ts
export function resolveMotion(mode: MotionMode, reduced: boolean): 'on' | 'off' {
  if (mode === 'system') return reduced ? 'off' : 'on';
  return mode;
}
```

## 3.2 画像の表示例

![サンプル図（架空の1x1画像）](images/diagram.png)

## 4. 受入条件

- [x] 見出し・段落・表が読みやすく表示される
- [x] コードブロックをコピーできる
- [x] Mermaid図を描画する（P0-03）
- [ ] PDFへ出力する（P1）

1. 文書を選択する
2. 目次から節へ移動する
   - 入れ子の項目も読みやすいこと
   - `inline code` や **強調**、~~取り消し~~ も確認する
3. 外部リンク [Electron Security](https://www.electronjs.org/docs/latest/tutorial/security) は確認ダイアログを経由する

注記付きの文章です[^1]。

[^1]: 脚注の表示確認用テキスト。

---

最終更新: 架空の日付
