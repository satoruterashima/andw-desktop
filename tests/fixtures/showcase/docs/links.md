# リンク確認ノート（架空）

## 1. 裸の相対パス

実装経緯は docs/progress/issue-007-report.md にまとめた。草案 docs/progress/issue-099-draft.md はまだ作成されていない。外部を指す ../../secret.md は開かない。

インラインコードの `docs/progress/issue-007-report.md` は実在するMarkdown文書なのでリンクになる。実在しない `docs/progress/not-there.md` と、`npm run build` のような普通のコードはコードのまま。次のコードブロックは自動リンクにしない。

```text
docs/progress/issue-007-report.md
```

## 2. 記法つきリンク

[報告書](progress/issue-007-report.md) は通常のリンクとして開く。
