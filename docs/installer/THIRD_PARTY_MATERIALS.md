# 第三者ライセンス資料の管理（開発者向け）

アプリに組み込む第三者コードのライセンス本文・著作権表示を、配布物に同梱するための仕組みと手順です。**法的助言ではありません。** この仕組みが通ることは、各ライセンスの条件を満たすという判定ではありません。

## 1. 対象と区別
| 版 | 資料 | 場所 |
| --- | --- | --- |
| **v0.1.1（公開済み）** | インストーラーには npm パッケージのライセンス本文がありません。補足資料を Release に添付しています（`…-0.1.1.txt` などの版を付けた名前）。 | [Release v0.1.1](https://github.com/satoruterashima/andw-desktop/releases/tag/v0.1.1)。このリポジトリでは変更しません |
| **v0.1.2 以降（開発中、未公開）** | インストーラーに `licenses\npm\` を同梱します。 | この文書の仕組み |

## 2. 仕組み
1. `npm run build` が、出力に実際に入ったモジュールと出力ファイルのハッシュを `dist/third-party/*.json` に記録します（Vite のプラグインと esbuild の metafile）。main／preload については、実行したビルドツールと版（`builders`）も記録します。
2. `npm run licenses` が、記録と確認済みの台帳を突き合わせ、`dist/third-party/licenses-npm/` を作ります。
3. `electron-builder` が、それを `licenses\npm\` に置きます。`beforePack`・`afterPack` で同じ検査を行うため、`electron-builder` を直接実行しても省けません。
4. `npm run dist:win:check` が、インストール先のファイルを再び照合します。

| ファイル（`third-party/`） | 内容 |
| --- | --- |
| `manifest.json` | パッケージと版、本文の場所と SHA-256、著作権表示の行、取り込み（inline）、固定ファイル、フォントと既存の通知 |
| `licenses/` | パッケージから取れない本文（取り込み分、埋め込みの表示、elkjs の内部部品、EPL-1.0） |
| `manifest.json` の `buildHelpers` | ビルドツールが main／preload に書き込む補助コードの確認結果（ツールと版、出力ごとの宣言名と SHA-256、ライセンスファイルの公開元） |
| `reviewed-notice-lines.json` | 組み込むコード内の著作権・`@license` の行のうち、確認したもの |
| `sources.json` | ソースのアーカイブ（版・取得元・SHA-256）。インストーラー部品の LGPL 分を含む |
| `THIRD-PARTY-NOTICES.txt`、`THIRD-PARTY-SOURCES-elkjs.txt` | 同梱する文書の確認済みの版。差分はここで見ます |

インストール先：

```
LICENSE.ANDW.txt   THIRD_PARTY_LICENSES.md   LICENSE.electron.txt   LICENSES.chromium.html
licenses\installer\   （7 ファイル、NSIS とプラグイン）
licenses\npm\         THIRD-PARTY-NOTICES.txt  THIRD-PARTY-SOURCES-elkjs.txt  EPL-1.0.html  SHA256SUMS.txt
resources\app.asar    dist/renderer/licenses/（フォントの OFL）
```

ソースのアーカイブ（約 13 MB と LGPL 分）はインストーラーに入れません。`release\third-party-sources\` に用意し、インストーラーと**同じ Release** に添付します。

## 3. 失敗する条件
本文・NOTICE・著作権表示の欠落、版の不一致、SHA-256 の不一致、台帳にないパッケージ・取り込み・補助コード・素材、確認していない著作権表示の行、記録後に変わった `dist/`、台帳から作る内容と確認済みの文書の差、ソースの記録の不足、（インストーラーの作成時は）ソースのアーカイブの不足、インストール先のファイルの欠落・相違・余分。台帳のパスが外へ出る場合や、リンク・ジャンクションも拒否します。

### 3.1 ビルドツールの補助コード（esbuild）
esbuild は、`__commonJS` や `__toESM` などの補助コードを出力に書き込みます。これはモジュールではないので、metafile にもソースマップにも現れません。検査は**出力ファイルそのもの**から、行頭で宣言された `__` で始まる名前と、その宣言の全文を取り出し、確認済みの内容と比べます。

次のいずれでも失敗します：記録にビルドツールと版がない／確認していないツール／版が違う（`build tool version changed`）／版は同じで補助コードが違う（`build helper code changed`）／`// src/…` の行がなく検査できない出力（圧縮など）／確認済みの出力がない。ツールのパッケージの節には、インストールされた版のライセンスファイルの全文が必要で、そのファイルは公開元として記録した SHA-256・blob と一致する必要があります。

**限界：** 検出は esbuild の非圧縮の出力の形に頼ります。`__` で始まらない形で書き込まれるコードは見つけられません。ビルドツールの記録はビルドスクリプトの自己申告で、出力がそのツールで作られたことの証明ではありません。SHA-256 の一致は「確認した内容と同じ」ことだけを示し、ライセンスや出所の正しさは、人の確認によります。

**esbuild を更新したとき：** `npm run build` の後、`node scripts/third-party-licenses.mjs --suggest` が新しい補助コードの宣言名と SHA-256 を表示します。出力の差分を読み、`buildHelpers`（版、公開元、SHA-256）と `esbuild` の節を直してください。

## 4. 検出できないもの
- 取り込み（inline）の検出は、ソースマップがあるファイルだけです。ソースマップのないパッケージの取り込みは、台帳の `"detect": "manual"` で管理します（現在は `roughjs` の 4 件）。**版が変わると失敗しますが、中身の自動確認はできません。**
- elkjs の内部部品（ELK、EMF、Xtext／Xtend、Guava、GWT）の版は、上流のビルド定義の記載です。出力からは確認できません。`elk.bundled.js` の SHA-256 を固定し、変わると失敗します。
- 組み込まれたコードの中の著作権・ライセンス表示は、確認済み（`reviewed-notice-lines.json`）にするだけでは足りません。そのパッケージの節に載せる（`manifest.json` の `lines`）か、載せなくてよい理由（`noticesCovered`）を記録します。
- 同梱コードのコメントが許諾条件を名指しする、または別の場所を参照する行は、`third-party/reviewed-license-refs.json` で「どの本文を載せたか」を記録します（`license`、`text` は節に載る本文の SHA-256）。未確認の行、本文が節にない、本文がその許諾文でない、版が変わった、のいずれでも失敗します。外から取得した本文は `manifest.json` の `source`（URL、コミット、blob、SHA-256）と一致する必要があります。
- 参照先が分かっても解決できない点は、`open` に理由を書きます。件数は検査の出力 `openLicenseReferences` に出ます。解決済みという意味ではありません。
- この検出は決まった言い回しに頼ります。許諾に触れないコメントや、コメントを持たずに写されたコードは見つけられません。
- Web Worker のように別に束ねられるスクリプトは、中のモジュールを記録できません。そのようなファイルがあると失敗します（使う場合は、記録の仕組みを先に拡張します）。
- 著作権の行もソースマップもなく写されたコードは、検出できません。

## 5. 依存を追加・更新するときの手順
1. `npm run build`、次に `npm run licenses` を実行し、失敗の内容を読みます。
2. `node scripts/third-party-licenses.mjs --suggest` で、台帳にないものを一覧にします。**出力はひな形です。そのまま写さないでください。**
3. 項目ごとに確認します：ライセンス（選択肢があるものは、どれを使うか）、LICENSE／NOTICE の本文、著作権表示、取り込み、ソースの提供が必要か。確認できないものは、追加せずに止めます。
4. `third-party/` を直し、`npm run licenses:update` で文書を作り直します。
5. `git diff third-party/` を読み、**承認を受けてから**コミットします（依存の更新と同じ変更にします）。
6. `npm test` と `npm run dist:win:dir` で確かめます。

elkjs を更新する場合は、`sources.json`（アーカイブと SHA-256、版）と `licenses/components/` も作り直します。

## 6. リリース前のチェックリスト
- [ ] `package.json` の版が新しい
- [ ] `npm run typecheck`、`npm test`、`npm run build`、`npm run licenses` が成功
- [ ] `npm run dist:win` と `npm run dist:win:check` が成功
- [ ] `licenses\npm\THIRD-PARTY-NOTICES.txt` を目視で確認（新しい依存の節）
- [ ] Release に、インストーラー・`.sha256`・`release\third-party-sources\` の全ファイルを添付する
- [ ] 添付後にダウンロードして、SHA-256 を照合する
- [ ] `THIRD_PARTY_LICENSES.md` の版と内容が、公開する版に合っている
- [ ] 未確認の事項（§4 など）を、公開の可否の判断者に伝えた
