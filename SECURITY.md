# セキュリティポリシー / Security Policy

## 対象 / Scope

| バージョン / Version | 対応 / Support |
| --- | --- |
| 0.1.x（Windows 11 x64） | ベストエフォート / best effort |

対象は ANDW 本体のソースコードです（Markdown の処理、図・画像の表示、PDF／HTML 出力、ファイルアクセス）。第三者のライブラリやフォント自体の脆弱性は、それぞれの配布元へ報告してください。ANDW がその影響を受ける場合は、お知らせいただけると助かります。
The scope is ANDW's own source code (Markdown handling, diagram and image display, PDF / HTML export, file access). Vulnerabilities in third-party libraries or fonts themselves should be reported to their respective upstream projects; if ANDW is affected, please let us know.

## 脆弱性の報告 / Reporting a vulnerability

**脆弱性の詳細を、公開の Issue・Pull Request・ディスカッションに書かないでください。**
**Please do not post vulnerability details in public issues, pull requests or discussions.**

GitHub の非公開の脆弱性報告（Private vulnerability reporting）を使ってください。このリポジトリの **Security タブ → "Report a vulnerability"** から報告できます。報告の内容は公開されず、報告者とリポジトリのメンテナーだけが見られます。
Please use GitHub private vulnerability reporting: open the **Security tab of this repository → "Report a vulnerability"**. The report is not public; only you and the repository maintainers can see it.

脆弱性の報告を受け付ける窓口は、この方法だけです。メールでの受付はしていません。
This is the only channel for vulnerability reports; reports are not accepted by email.

## 報告に含めてほしい情報 / What to include

- 影響を受けるバージョンと環境 / Affected version and environment
- 再現手順 / Steps to reproduce
- 想定される影響 / Expected impact

**実在する個人情報・秘密情報・社内文書は含めないでください。** 再現にはダミーのデータを使ってください。
**Do not include real personal data, secrets or private documents.** Use dummy data to reproduce the problem.

## 対応方針 / Response policy

これは個人が運用する初期バージョンのプロジェクトです。回答の時期や修正の時期は保証できませんが、ベストエフォートで確認します。
This is an early-stage, individually maintained project. We cannot guarantee response or fix times, but reports are handled on a best-effort basis.
