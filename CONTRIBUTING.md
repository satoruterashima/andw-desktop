# 貢献ガイド / Contributing

ご関心ありがとうございます。Issue と Pull Request を歓迎します。
Thank you for your interest. Issues and pull requests are welcome.

## 始める前に / Before you start

- **セキュリティ上の問題は Issue にしないでください** → [SECURITY.md](SECURITY.md)
  **Do not report security problems in an issue** → [SECURITY.md](SECURITY.md)
- ANDW は**ドキュメント閲覧に特化**したアプリです。汎用エディタ・IDE・タスク管理への拡張は範囲外です。
  ANDW is focused on **reading documents**. General editor, IDE and task-management features are out of scope.
- 大きな変更は、実装の前に Issue で相談してください。
  For larger changes, please discuss in an issue before implementing.

## 不具合の報告と機能提案 / Issues

Issue テンプレートに沿って、バージョン・OS・再現手順を書いてください。**実在する個人情報・秘密情報・社内文書は貼らないでください。**
Please follow the issue templates and include the version, OS and steps to reproduce. **Do not paste real personal data, secrets or private documents.**

## Pull Request の作成 / Pull requests

1. リポジトリをフォークし、ブランチを作成します。
   Fork the repository and create a branch.
2. 次のコマンドが通ることを確認します（Node.js 22、Windows 11 x64 を想定）。
   Make sure the following pass (Node.js 22, Windows 11 x64 assumed).

   ```powershell
   npm ci
   npm run typecheck
   npm test
   ```

3. 画面や出力に関わる変更では、E2E テスト（`npm run test:e2e`。Windows 上で実際にウィンドウを開きます。`fonts` と `pdf-boundary` のテストには Python と PyMuPDF が必要です）も実行してください。
   For changes that affect screens or exports, also run the E2E tests (`npm run test:e2e`; it opens real windows on Windows, and the `fonts` and `pdf-boundary` tests need Python and PyMuPDF).
4. 各コミットに `Signed-off-by` を付けます（`git commit -s`。下の「DCO」を参照）。
   Sign off each commit (`git commit -s`; see "DCO" below).
5. PR テンプレートに沿って、変更内容・テスト結果・**第三者のコードや素材の有無と、その出所・ライセンス**を書いてください。
   Follow the PR template: describe the change, the test results, and **any third-party code or assets with their source and license**.

## 審査と取り込み / Review and merging

- 自動ではマージしません。提出された変更は、メンテナーが出所・ライセンス・安全性・テストを審査します。
  Nothing is merged automatically. The maintainer reviews each submission for provenance, license, safety and tests.
- 審査のうえで反映するため、PR がそのままの形（そのままのマージ）で取り込まれるとは限りません。
  Because changes are applied after review, a pull request is not necessarily merged as submitted.
- 依存パッケージの追加、`package.json`・`package-lock.json`・`.github/` の変更、画像・フォント・実行ファイルの追加は、特に慎重に確認します。理由を PR に書いてください。
  Adding dependencies, changing `package.json`, `package-lock.json` or `.github/`, and adding images, fonts or binaries get extra scrutiny. Please explain why in the PR.

## ライセンスとクレジット / License and credit

### 貢献のライセンス / License of contributions

- ANDW 本体のライセンスは **MIT License** です（[LICENSE](LICENSE)）。
  ANDW itself is licensed under the **MIT License** ([LICENSE](LICENSE)).
- 貢献（コード・文書など）は、ANDW 本体と同じ **MIT License** で提供していただきます（inbound = outbound）。Pull Request を提出することで、あなたの貢献をこの条件で提供することに同意したものとします。別途の契約（CLA）はありません。
  Contributions (code, documentation and so on) are accepted under the **MIT License**, the same license as ANDW itself (inbound = outbound). By submitting a pull request, you agree to provide your contribution under these terms. There is no separate contributor license agreement (CLA).
- 第三者のコードやデータを含める場合は、出所とライセンスを明記してください。**ライセンスが不明なコードは受け付けられません。**
  If you include third-party code or data, state its source and license. **Code with an unclear license cannot be accepted.**

### DCO（出所の宣誓）/ DCO (Developer Certificate of Origin)

- 各コミットに `Signed-off-by: 氏名 <メールアドレス>` の行を付けて（`git commit -s`）、[Developer Certificate of Origin 1.1](https://developercertificate.org/) に同意したことを示してください。Sign-off の無いコミットは取り込めません。
  Add a `Signed-off-by: Name <email>` line to each commit (`git commit -s`) to certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/). Commits without a sign-off cannot be accepted.
- `Signed-off-by` の氏名とメールアドレスは、コミットの作者情報（Author）と同じものにしてください。
  The name and email in `Signed-off-by` should match the commit author.
- **個人情報の公開についての注意：** `Signed-off-by` とコミットの作者情報の氏名・メールアドレスは、公開の Git 履歴にそのまま残り、後から消すことは実質的にできません。メールアドレスを公開したくない場合は、GitHub の noreply アドレスを使えます。
  **Privacy notice:** the name and email in `Signed-off-by` and in the commit author are recorded as-is in the public Git history and practically cannot be removed later. If you do not want to publish your email address, you can use your GitHub noreply address.

### クレジット（作者情報）/ Credit (authorship)

- 作者情報の保持は、上のライセンスの提供とは別のものです。クレジットを残すことで、ライセンスの条件が変わることはありません。
  Keeping your authorship is separate from the license grant above; crediting you does not change the license terms.
- 審査のうえで反映する際は、できる限りあなたのコミットの作者情報（Author）をそのまま残します。それができない場合は、`Co-authored-by` の表記と、元の Pull Request へのリンクでクレジットを明示します。
  When a reviewed change is applied, your commit authorship is kept as it is wherever possible. Where that is not possible, credit is given with a `Co-authored-by` trailer and a link to the original pull request.
