# インストーラーのビルドと検査（開発者向け）

- **実行する場所：** リポジトリの直下（PowerShell）です。
- **前提：**
  - Windows 11 x64、Node.js 22.12 以上（作成時の確認は Node.js 24.19.0、npm 12.0.2）。
  - ネットワークに接続できること。初回は、electron-builder が Electron の zip と NSIS などのツールを GitHub から取得し、`%LOCALAPPDATA%\electron\Cache` と `%LOCALAPPDATA%\electron-builder\Cache` に保存します。
- **公開しないこと：** どのスクリプトも、`--publish never` で実行します。GitHub のトークンは要りません。アップロード、Release の作成、署名はしません。

## 1. 構成
- **ツール：** electron-builder 26.18.0（`devDependencies`）と NSIS。設定は `electron-builder.yml` です。
- **インストーラー：** 対話型（`oneClick: false`）、このユーザーだけ（`perMachine: false`、昇格しない）、インストール先は変更可、デスクトップのショートカットは作らない。
- **署名：** しません。
- **Electron の fuses：** `runAsNode`・`nodeOptions`・`nodeCliInspect` を無効、`onlyLoadAppFromAsar` を有効にしています。
- **ライセンスの通知：** `build/installer-licenses/` の7ファイルを、インストール先の `licenses\installer\` に置きます（[INSTALLER_LICENSES.md](INSTALLER_LICENSES.md)）。
- **WinShell は含めません：** `beforePack` が、NSIS テンプレートの複製と `WinShell.dll` を除いたプラグインのフォルダを `dist/` に作ります（[scripts/nsis/no-winshell.mjs](../../scripts/nsis/no-winshell.mjs)）。electron-builder を更新するとビルドが中止されるので、テンプレートの差分を確認してから版とハッシュを更新し、インストール・更新・削除を試験し直します。
- **組み込むコードのライセンス：** `licenses\npm\` に、ビルドから生成・検査した通知を置きます。検査に失敗すると、パッケージは作られません（[THIRD_PARTY_MATERIALS.md](THIRD_PARTY_MATERIALS.md)）。

## 2. 手順
1. 依存を入れます（lockfile のとおり）。

   ```powershell
   npm ci
   ```

   npm 12 は、インストールスクリプトを既定で止めます。`node_modules\electron\dist` が無い場合は、Electron 自身のインストール処理を1回実行します。

   ```powershell
   node node_modules/electron/install.js
   ```

2. 試験をします。

   ```powershell
   npm run typecheck
   ```

   ```powershell
   npm test
   ```

3. インストーラーを作ります（`npm run build`、ライセンスの検査、ソースの用意の後で electron-builder を実行します）。

   ```powershell
   npm run dist:win
   ```

   - **成功したとき：** `release\ANDW-Setup-<version>-x64.exe` と `release\win-unpacked\`（インストールされる中身）ができます。
   - **失敗したとき：** ログの `•` の行（electron-builder）と、`error` の行を確かめます。`third-party license check failed` の場合は、続く行が原因です（[THIRD_PARTY_MATERIALS.md](THIRD_PARTY_MATERIALS.md) §5）。
   - インストーラーを作らずに中身だけ確かめる場合は `npm run dist:win:dir` です（ソースのアーカイブは要りません）。

4. 中身を検査し、SHA-256 を作ります。

   ```powershell
   npm run dist:win:check
   ```

   - **検査すること：**
     - インストーラーのサイズと SHA-256。`release\ANDW-Setup-<version>-x64.exe.sha256` も作ります。
     - `app.asar` に、決めたファイルだけが入っていること。ローカルのビルドとバイト単位で同じであること。
     - ライセンスのファイル、フォント、Mermaid のサンドボックスがあること。`licenses\installer\` の7ファイルが `build/installer-licenses/` とバイト単位で同じであること。
     - 同梱された `package.json` の version と main。
     - ライセンスの検査（`npm run licenses` と同じ内容）。`licenses\npm\` が確認済みのものと一致すること。ソースのアーカイブがそろっていること。
     - fuses の状態。
   - **結果：** `release\check-report.json` に書きます。問題があれば、終了コード 1 になります。

5. 第三者ソース（インストーラー部品の LGPL、アプリに組み込む Eclipse Public License の部品）を用意します。`npm run dist:win` の中でも実行されます。

   ```powershell
   npm run dist:win:sources
   ```

   - `third-party/sources.json` の 9 件（StdUtils 1.14・Nsis7z 19.00・7-Zip 19.00、elkjs・ELK・EMF・Xtext／Xtend）を、決めた URL から取得します。用意済みで一致するものは取得しません。
   - 記録した SHA-256 と一致したものだけを、`release\third-party-sources\` に置きます（`SHA256SUMS.txt`・`README.txt` も作ります）。
   - 手元にある場合は、`-- --from <フォルダ>` を付けると、そこから使います（複数指定できます）。
   - インストーラーを配布するときは、これらを**同じ場所**に置きます（LGPL 2.1 の第4条、EPL の部品のソースの案内）。

6. Windows Defender で検査します（任意）。

   ```powershell
   & "$env:ProgramFiles\Windows Defender\MpCmdRun.exe" -Scan -ScanType 3 -File "$PWD\release\ANDW-Setup-<version>-x64.exe" -DisableRemediation
   ```

   「found no threats」と表示されれば、脅威はありません。`-DisableRemediation` を付けているので、見つかっても自動で削除・隔離はしません。

### ffmpeg.dll の取得と差し替え（ADR-054）
- `electron-builder` の実行時に自動で行います。`beforePack` が `.cache/ffmpeg/<asset>` を確認し、無ければ `third-party/ffmpeg.json` の URL（Electron の公式 Release）から取得して SHA-256 を照合します。`afterPack` がパッケージ内の `ffmpeg.dll` を置き換えます。
- オフラインでビルドする場合は、公式の ZIP を `.cache/ffmpeg/` に置きます（ハッシュが違えば使いません）。
- `npm run dist:win:check` が、`release/win-unpacked/ffmpeg.dll` が固定した版であることを確認します。インストーラーの中身は、インストール後の DLL の SHA-256 で確認します。
- 利用者による差し替え（LGPL）は、インストール先の `ffmpeg.dll` を、控えを残してから置き換えます（`FFMPEG-NOTICE.txt`）。

## 3. 配布する ANDW.exe そのものの検査（改変しない）
```powershell
node scripts/verify-packaged-exe.mjs
```

- **対象：** `release\win-unpacked\ANDW.exe`（配布物と同じもの。1バイトも変えません）です。
- **確かめること：**
  - PE ヘッダー：x64、GUI、ASLR、DEP、CFG
  - 通常の起動：`andw-app://` で描画され、版が表示される
  - fuses が効いていること：`--inspect` でポートが開かない、`ELECTRON_RUN_AS_NODE` と `NODE_OPTIONS` が無視される
- **注意：** ウィンドウを開きます。userData は、毎回新しい一時フォルダを使います（`%APPDATA%\ANDW` には触れません）。

## 4. パッケージ版のスモーク試験（任意）
配布用の ANDW.exe は、`--inspect` を無視する fuse を無効にしています。そのため、Playwright で操作できるのは、**その fuse だけを戻したコピー**です。

1. コピーを作ります。リポジトリの外の、まだ無いフォルダを指定します。

   ```powershell
   node scripts/packaged-smoke-copy.mjs "$env:TEMP\andw-pkgtest\app"
   ```

   違いが `ANDW.exe` の1バイト（その fuse）だけで、`app.asar` を含むほかのファイルが同じであることを確かめ、結果を表示します。このコピーは配布しません。

2. スモーク試験を実行します（ウィンドウを開きます）。

   ```powershell
   $env:ANDW_PACKAGED_EXE = "$env:TEMP\andw-pkgtest\app\ANDW.exe"; npx playwright test tests/e2e/packaged-smoke.spec.ts
   ```

   `ANDW_PACKAGED_EXE` を指定しない場合、この試験は SKIP になります。そのため、通常の `npm run test:e2e` には影響しません。

## 5. 配布物の扱い
- **配布するもの：** `ANDW-Setup-<version>-x64.exe`、その `.sha256`、`release\third-party-sources\` の9つのアーカイブと `SHA256SUMS.txt`・`README.txt`・`THIRD-PARTY-SOURCES-elkjs.txt`。
- **配布しないもの：** `win-unpacked\`、`builder-debug.yml`（ローカルのパスを含む）、`check-report.json`。
- **Git：** `release/` は `.gitignore` の対象です。コミットしません。

## 6. アイコンを作り直す場合
```powershell
npm run icon
```

`build/icon.ico` を、`scripts/make-icon.mjs` で作り直します（同じ入力なら、同じバイト列になります）。
