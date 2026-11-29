# Mermaid 3種の確認（架空）

ANDW-P0-04-DEC-01 の受入試験用の架空の文書です。フローチャート・シーケンス図・クラス図を、日本語ラベルと長いラベルで描画します。

## 1. フローチャート（flowchart）

```mermaid
flowchart TD
  A[フォルダを開く] --> B{ANDW.mdはあるか}
  B -- はい --> C[定義を検証して役割で分類する]
  B -- いいえ --> D[Quick Viewとしてフォルダ構成のまま表示する]
  C --> E[とても長いラベルの例：本文をMarkdownから描画し、テーマと図の配色を適用して、履歴とパンくずを更新する]
  D --> E
```

## 2. シーケンス図（sequenceDiagram）

```mermaid
sequenceDiagram
  participant U as 利用者
  participant V as ANDWビューア
  participant F as ローカルフォルダ
  U->>V: フォルダを開く
  V->>F: ANDW.mdを読み取る（読み取り専用）
  F-->>V: 定義と文書の一覧
  Note over U,F: ファイルは書き換えない。とても長い注釈の例：変更は利用者の明示操作だけで行う
  V-->>U: 文書をMarkdownから整えて表示する
  alt 図の描画に失敗
    V-->>U: 元のコードを表示する
  end
```

## 3. クラス図（classDiagram）

```mermaid
classDiagram
  class 文書 {
    +String タイトル
    +String 役割
    +読み込む() void
    +表示する(テーマ) void
  }
  class テーマ {
    +String 名前
    +適用する() void
  }
  class 長い名前のクラスの例_ドキュメントレンダリング設定 {
    +int 最大文字数
    +検証する() bool
  }
  文書 --> テーマ : 使う
  文書 <|-- 長い名前のクラスの例_ドキュメントレンダリング設定
```

## 4. 失敗する図（元のコードへ戻る）

```mermaid
flowchart TD
  A[開始 --> ((
```

```mermaid
sequenceDiagram
  participant 利用者
  利用者->>: 宛先のない矢印
```

```mermaid
classDiagram
  class {
```

以上。
