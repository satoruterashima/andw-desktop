# Windows インストーラーの第三者ライセンス

- **対象：** `ANDW-Setup-0.1.1-x64.exe`（electron-builder 26.18.0 で作成）
- **位置づけ：** 調べた事実と、メンテナーの判断を記録したものです。**法的助言ではありません。**
- **ANDW 本体・Electron・フォント・npm の依存：** [THIRD_PARTY_LICENSES.md](../../THIRD_PARTY_LICENSES.md) を参照してください。この文書は、インストーラーそのもの（NSIS とそのプラグイン）だけを扱います。

## 1. インストーラーに組み込まれる部品
makensis の出力（`-V4`）で確かめた、インストーラー・アンインストーラーに組み込まれるプラグインです。

| 部品 | 組み込み先 | ライセンス | 状態 |
| --- | --- | --- | --- |
| NSIS 3.0.4.1（実行部分）、`System`・`nsDialogs`・`nsExec` | インストーラー・アンインストーラー | zlib/libpng（圧縮部分：zlib／bzip2／LZMA は CPL 1.0） | 通知を同梱 |
| `StdUtils` 1.14 | インストーラー・アンインストーラー | GNU LGPL 2.1 以降（作者による補足あり） | 条件付きで対応（§2） |
| `nsis7z` 19.00 | インストーラー | 7-Zip 19.00 の GNU LGPL の部分とパブリックドメインの部分 | 条件付きで対応（§2） |
| `WinShell` 20121005 | インストーラー・アンインストーラー | 「Freeware」の表記だけ | **再配布の許諾は未確認**（§3） |

- 第三者の3つの DLL は、上流の配布物（`StdUtils.2018-10-27.zip`・`Nsis7z_19.00.7z`・`WinShell.zip`）の DLL と**バイト単位で同じ**で、改変していません。

## 2. StdUtils と nsis7z（LGPL）への対応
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

- **nsis7z のソースの突き合わせ：** プロジェクトファイルに載る361項目のうち、18項目がプラグインの配布物、342項目が 7-Zip 19.00 の公式ソースにあります（残る1項目は、名前だけが残るコンパイルされないヘッダー）。RAR（unRAR の制限付き）と LZFSE（BSD）のコードは、コンパイルの対象にありません。
- **残る点：**
  - nsis7z の DLL が、これらのソースから正確にビルドされたことは、再現ビルドでは確かめていません。
  - LGPL への対応は、専門家による確認を受けていません。

## 3. WinShell（再配布の許諾は未確認）
- **事実：**
  - 作者は Anders（NSIS の開発者）で、NSIS 公式の Wiki（https://nsis.sourceforge.io/WinShell_plug-in ）で配布されています。
  - 表記は「License: Freeware」だけです。上流の zip には DLL しかなく、ライセンスの文書もソースもありません。
  - 作者による再配布の条件の文面は、見つかっていません。
  - electron-builder は、アンインストーラーのテンプレートでこのプラグインを常に使うため、設定では外せません。
- **メンテナーの判断（2026-11-30）：** 許諾の文面が無いことを承知のうえで、electron-builder の標準の構成のまま組み込んで配布します。これは**リスクの受け入れ**であり、ライセンスの問題が解決したという意味ではありません。
- **メンテナーの再確認（2026-12-06）：** 再配布の許諾が未確認であることを認識したうえで、リスクを受け入れ、公開の方針を継続します。**このリスクの受け入れは、許諾を得たことを意味しません。** StdUtils・nsis7z の LGPL 対応の専門家による確認、BIZ UDPGothic の OFL への適合の専門家による確認も、未了のままです（解決済みとは扱いません）。
- **見直す条件：** 作者などから異議や別の条件が示された場合、または electron-builder が WinShell の扱いを変えた場合は、この判断を見直します。
- **再評価：** 権利者からの異議・連絡、または新しい情報（許諾の文面の発見、electron-builder の変更など）があれば、この判断を再評価します。
- **権利者の方へ：** 再配布の条件について連絡がある場合は、[SECURITY.md](../../SECURITY.md) ではなく、[GitHub の Issues](https://github.com/satoruterashima/andw-desktop/issues) でお知らせください。
