# 悪意ある入力の確認（架空）

この文書には、実行されてはならない内容が含まれています。

<script>window.__andwPwned = true; alert('xss')</script>

<img src="x" onerror="window.__andwPwned = true">

インラインHTML <b onclick="window.__andwPwned = true">太字タグ</b> は表示されません。

- [javascriptリンク](javascript:window.__andwPwned=true)
- [fileリンク](file:///C:/Windows/win.ini)
- [dataリンク](data:text/html,<script>alert(1)</script>)
- [ルート外への相対リンク](../../outside.md)
- [絶対パスリンク](/etc/passwd)
- ![外部画像](https://example.invalid/tracker.png)

```mermaid
flowchart LR
  A["<img src=x onerror=alert(1)>"] --> B
  click A "javascript:alert(1)"
```
