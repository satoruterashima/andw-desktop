# Windows インストーラーの第三者ライセンス

- **対象：** `ANDW-Setup-0.1.1-x64.exe`（公開済み。electron-builder 26.18.0 で作成）。開発中の 0.1.2（未公開）も同じ版の electron-builder で作りますが、**WinShell を含めません**（§3）
- **位置づけ：** インストーラーに含まれる部品と、そのライセンスの情報です。**法的助言ではありません。**
- **ANDW 本体・Electron・フォント・npm の依存：** [THIRD_PARTY_LICENSES.md](../../THIRD_PARTY_LICENSES.md) を参照してください。この文書は、インストーラーそのもの（NSIS とそのプラグイン）だけを扱います。

## 1. インストーラーに組み込まれる部品
0.1.2 のインストーラー・アンインストーラーに組み込まれる部品です。

| 部品 | 組み込み先 | ライセンス | 状態 |
| --- | --- | --- | --- |
| NSIS 3.0.4.1（実行部分）、`System`・`nsDialogs`・`nsExec` | インストーラー・アンインストーラー | zlib/libpng（圧縮部分：zlib／bzip2／LZMA は CPL 1.0） | 通知を同梱 |
| `StdUtils` 1.14 | インストーラー・アンインストーラー | GNU LGPL 2.1 以降（作者による補足あり） | 通知を同梱、ソースを提供（§2） |
| `UAC` | インストーラー・アンインストーラー | zlib（公式ページの表記） | 通知を同梱（§4） |
| `nsis7z` 19.00 | インストーラー | 7-Zip 19.00 の GNU LGPL の部分とパブリックドメインの部分 | 通知を同梱、ソースを提供（§2） |

- `StdUtils` と `nsis7z` の DLL は、上流の配布物（`StdUtils.2018-10-27.zip`・`Nsis7z_19.00.7z`）の DLL と**バイト単位で同じ**で、改変していません。`UAC` も、作者の `UAC.zip`（0.2.4c）の x86-unicode の DLL と同一です（§4）。

## 2. StdUtils と nsis7z（LGPL）
- **通知とライセンス本文：** インストール先の `licenses\installer\` に、次の7ファイルを置いています（第三者の6ファイルは、上流の原本とバイト単位で同じ）。

  | ファイル | 内容 |
  | --- | --- |
  | `INSTALLER-THIRD-PARTY-NOTICES.txt` | 各部品の著作権者・ライセンス・ソースの入手先の説明 |
  | `NSIS-COPYING.txt` | NSIS 3.0.4.1 の COPYING |
  | `LGPL-2.1.txt` | GNU LGPL 2.1 の本文（StdUtils の配布物の `LGPL.txt`） |
  | `StdUtils-LGPL_CLARIFICATION.txt` | StdUtils の作者による、LGPL の適用の補足 |
  | `StdUtils-blake2-COPYING.txt` | StdUtils が含む blake2（CC0 1.0） |
  | `StdUtils-rhash-COPYING.txt` | StdUtils が含む rhash（RHash License） |
  | `7-Zip-19.00-License.txt` | 7-Zip 19.00 の `DOC/License.txt` |

- **ソースの提供：** インストーラーと**同じ場所**（GitHub の Release のページ）に、次の改変していない上流のアーカイブを置きます。`npm run dist:win:sources` で、決めた URL から取得し、SHA-256 を照合して用意します。

  | アーカイブ | SHA-256 | 対応する DLL | 上流 |
  | --- | --- | --- | --- |
  | `StdUtils.2018-10-27.zip` | `3ffe893dc7477fdb1cac551a86ae017509e1f2d0ebdc7185fd0fbaf20870688c` | StdUtils.dll（ソース一式を含む） | https://github.com/lordmulder/stdutils/releases/download/1.14/StdUtils.2018-10-27.zip |
  | `Nsis7z_19.00.7z` | `6f2f3730049926f40442ee0c8b7d3e3dee7ace544d82467ff8059ea3f4201c58` | nsis7z.dll（プラグイン自身のソース） | https://nsis.sourceforge.io/mediawiki/images/6/69/Nsis7z_19.00.7z |
  | `7z1900-src.7z` | `9ba70a5e8485cf9061b30a2a84fe741de5aeb8dd271aab8889da0e9b3bf1868e` | nsis7z.dll（7-Zip 19.00 の部分） | https://www.7-zip.org/a/7z1900-src.7z |

- **DLL の由来：** 2つの DLL は上流の配布物のバイナリをそのまま使っています。ANDW では、ソースから再ビルドしていません。
- **nsis7z のソースの突き合わせ：** プロジェクトファイルに載る361項目のうち、18項目がプラグインの配布物、342項目が 7-Zip 19.00 の公式ソースにあります（残る1項目は、名前だけが残るコンパイルされないヘッダー）。RAR（unRAR の制限付き）と LZFSE（BSD）のコードは、コンパイルの対象にありません。

## 3. WinShell（0.1.2 から含めない）
- **版ごとの違い：**

  | 版 | `WinShell` | 通知 |
  | --- | --- | --- |
  | 0.1.1（公開済み） | 含む（インストーラーとアンインストーラー） | 同梱の通知に記載あり |
  | 0.1.2 以降 | 含まない | 記載なし |

- **0.1.1（公開済み）の記録：**
  - `WinShell` 20121005（作者 Anders）。配布元は https://nsis.sourceforge.io/WinShell_plug-in 、上流の zip は https://nsis.sourceforge.io/mediawiki/images/5/54/WinShell.zip です。
  - 作者の表記は「License: Freeware」だけです。上流の zip には DLL だけがあり、ライセンスの文書とソースはありません。**第三者として再配布してよいという許諾は確認できていません。** 0.1.1 の通知には、ANDW の権利者の判断で、未解決のリスクとして受け入れて含めたと記載しています。
  - 同梱した DLL（`Plugins/x86-unicode/WinShell.dll`、SHA-256 `9be85b986ea66a6997dde658abe82b3147ed2a1a3dcb784bb5176f41d22815a6`）は、上流の zip の DLL とバイト単位で同じことを 2026-11-30 に確認しました。改変していません。
  - 公開済みの 0.1.1 のファイルは変更していません。
- **0.1.2 から：** `WinShell` を組み込みません。ショートカットの AppUserModelID の設定、ピン留めの解除、ジャンプリストの削除は、ANDW のスクリプト [scripts/nsis/andwShell.nsh](../../scripts/nsis/andwShell.nsh)（MIT）が、NSIS の `System` プラグインと NSIS に付属するヘッダー（`Include/Win/COM.nsh`・`Propkey.nsh`）で、Windows の Shell の COM インターフェースを呼んで行います。`WinShell` のコードは使っていません。
- **仕組み：** ビルドのときだけ、electron-builder 26.18.0 の NSIS テンプレートの複製（`WinShell` の呼び出し 10 か所を置換）と、`WinShell.dll` を除いたプラグインのフォルダを `dist/` に作ります（[scripts/nsis/no-winshell.mjs](../../scripts/nsis/no-winshell.mjs)）。テンプレートの内容や electron-builder の版が想定と違う場合は、ビルドを中止します。
- **0.1.1 からの更新：** 上書き更新では、新しいインストーラーが、インストール済みの 0.1.1 のアンインストーラー（`WinShell` を含む、利用者の PC にすでにあるファイル）を実行します。インストーラーを手で実行した更新では、古いアンインストーラーがショートカットの処理（`WinShell` の呼び出し）も行ってショートカットを削除し、そのあと新しいインストーラーが作り直して AppUserModelID を設定します（インストール先を変えられる設定のため。0.1.1 と同じ版の仕組みです）。タスクバーなどのピン留めは、外れる可能性があります。

## 4. UAC
- electron-builder の標準のテンプレートが組み込む、作者 Anders のプラグインです（https://nsis.sourceforge.io/UAC_plug-in ）。公式ページの表記は「License: zlib」です。
- DLL には版と著作権の情報がなく、公式ページにも著作権の表示は見つかりませんでした。DEV-033-R4 までに、作者の `UAC.zip`（0.2.4c、`License.txt` は zlib/libpng、Copyright (C) Anders Kjersem）の DLL と同一であることを確認しました。
- **0.1.1（公開済み）の通知には、この部品の記載がありません**（0.1.2 の調査で、インストーラーを展開して見つけました）。0.1.2 から通知に記載します。
