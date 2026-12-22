# Third-Party Licenses / 第三者ライセンス

This file lists third-party software and fonts that ANDW uses or bundles, and the license each one is available under. It is **not legal advice**. Items that could not be verified are marked **unverified** or **open**.
本書は、ANDW が利用・同梱する第三者のソフトウェアとフォントについて、適用されるライセンスを整理したものです。**法的助言ではありません。** 確認できていない項目は「未確認」「未解決」と明記しています。

*Last checked: 2026-11-23 (ANDW 0.1.0, `package-lock.json` lockfileVersion 3, npm 12.0.2, Node.js 24.19.0). Updated 2026-11-30 for ANDW 0.1.1 (Windows installer): §5, §5.1 and the counts in §6; the runtime list (§2) was unchanged by this update.*

## 1. Scope / 適用範囲

- **ANDW's own source code** is licensed under the MIT License — see [LICENSE](LICENSE) (`Copyright (c) 2026 SATO Works`). The MIT License covers only the parts that ANDW's rights holder is able to license under it.
  ANDW 本体のソースコードは MIT License です（[LICENSE](LICENSE)）。MIT が及ぶのは、ANDW の権利者が MIT で許諾できる部分だけです。
- **Third-party works are not re-licensed under ANDW's MIT License.** Each of the following keeps its own license and copyright notice: bundled fonts (§4), npm packages (§2, §3) and Electron / Chromium (§5).
  第三者の著作物を ANDW の MIT に再ライセンスするものではありません。フォント（§4）、npm パッケージ（§2・§3）、Electron／Chromium（§5）には、それぞれのライセンスと著作権表示が適用されます。
- This repository provides ANDW's source code. A Windows x64 installer of ANDW 0.1.1 is published on the GitHub Release page of v0.1.1 (see §5, §5.1 and [docs/installer/INSTALLER_LICENSES.md](docs/installer/INSTALLER_LICENSES.md)).
  このリポジトリは ANDW のソースコードを提供します。ANDW 0.1.1 の Windows x64 インストーラーは、GitHub の Release v0.1.1 のページで公開しています（§5・§5.1、[docs/installer/INSTALLER_LICENSES.md](docs/installer/INSTALLER_LICENSES.md)）。
- **The v0.1.1 installer does not include the license texts or copyright notices of the npm packages bundled into the app** (§2, including elkjs, §3.1). The files it does include are listed in §5 and §5.1.
  **v0.1.1 のインストーラーには、アプリに組み込まれる npm パッケージ（§2。§3.1 の elkjs を含みます）のライセンス本文と著作権表示が含まれていません。** 含まれるファイルは §5・§5.1 のとおりです。
- **Supplementary files for v0.1.1** are on the [v0.1.1 Release page](https://github.com/satoruterashima/andw-desktop/releases/tag/v0.1.1): the license texts and notices of the bundled npm packages, and the source code of elkjs and the Eclipse-licensed components compiled into it (`THIRD-PARTY-NOTICES-npm-0.1.1.txt`, `EPL-1.0.html`, `THIRD-PARTY-SOURCES-elkjs-0.1.1.txt` and the source archives it lists). The installer itself is unchanged, so copies already downloaded or installed do not contain these files.
  **v0.1.1 の補足資料**は、[Release v0.1.1 のページ](https://github.com/satoruterashima/andw-desktop/releases/tag/v0.1.1) にあります。組み込まれる npm パッケージのライセンス本文と表示、elkjs とその中の Eclipse Public License の部品のソースコードです（`THIRD-PARTY-NOTICES-npm-0.1.1.txt`、`EPL-1.0.html`、`THIRD-PARTY-SOURCES-elkjs-0.1.1.txt` と、そこに載るソースのアーカイブ）。インストーラーは変えていないため、取得済み・インストール済みのものには含まれません。
- **Builds from this source tree after v0.1.1 (not released yet)** install the license texts and notices of the code compiled into the app in `licenses/npm/` (`THIRD-PARTY-NOTICES.txt`, `THIRD-PARTY-SOURCES-elkjs.txt`, `EPL-1.0.html`). That folder is generated from what was actually built; how it is checked, and what cannot be detected automatically, is described in [docs/installer/THIRD_PARTY_MATERIALS.md](docs/installer/THIRD_PARTY_MATERIALS.md). The list in §2 is the lockfile's dependency list, not the list of compiled code.
  **v0.1.1 より後にこのソースから作るもの（未公開）** は、アプリに組み込まれるコードのライセンス本文と表示を `licenses/npm/` に同梱します。実際のビルドから作ります。検査の内容と、自動では検出できない範囲は [docs/installer/THIRD_PARTY_MATERIALS.md](docs/installer/THIRD_PARTY_MATERIALS.md) のとおりです。§2 は lockfile の依存の一覧で、組み込まれるコードの一覧ではありません。

## 2. Runtime npm dependencies / 実行時の npm 依存

All 192 non-dev entries of `package-lock.json` (the packages ANDW's production dependency tree resolves to), with the version and the SPDX expression recorded in the lockfile. The license text and copyright notice of each package are in the license file named in the last column (inside the installed package under `node_modules/…`; they are not copied into this repository).
`package-lock.json` の dev 以外の全 192 件です。版とライセンス識別子はロックファイルの値です。各パッケージのライセンス全文と著作権表示は、右端に示す同梱ファイル（インストール後の `node_modules/…` 内）にあります。

Summary by SPDX expression: MIT 141 / ISC 35 / Apache-2.0 6 / BSD-3-Clause 6 / Unlicense 1 / (MPL-2.0 OR Apache-2.0) 1 / EPL-2.0 OR GPL-3.0-or-later 1 / none declared 1.

| Package | Version | License (lockfile SPDX) | Location of license text / notices |
| --- | --- | --- | --- |
| @antfu/install-pkg | 2.1.0 | MIT | `node_modules/@antfu/install-pkg/` LICENSE |
| @braintree/sanitize-url | 7.1.2 | MIT | `node_modules/@braintree/sanitize-url/` LICENSE |
| @chevrotain/cst-dts-gen | 13.2.0 | Apache-2.0 | `node_modules/@chevrotain/cst-dts-gen/` LICENSE.txt |
| @chevrotain/gast | 13.2.0 | Apache-2.0 | `node_modules/@chevrotain/gast/` LICENSE.txt |
| @chevrotain/regexp-to-ast | 13.2.0 | Apache-2.0 | `node_modules/@chevrotain/regexp-to-ast/` LICENSE.txt |
| @chevrotain/types | 13.2.0 | Apache-2.0 | `node_modules/@chevrotain/types/` LICENSE.txt |
| @chevrotain/utils | 13.2.0 | Apache-2.0 | `node_modules/@chevrotain/utils/` LICENSE.txt |
| @iconify/types | 2.0.0 | MIT | `node_modules/@iconify/types/` license.txt |
| @iconify/utils | 3.1.7 | MIT | `node_modules/@iconify/utils/` license.txt |
| @mermaid-js/parser | 2.0.1 | MIT | `node_modules/@mermaid-js/parser/` LICENSE |
| @types/d3 | 7.4.3 | MIT | `node_modules/@types/d3/` LICENSE |
| @types/d3-array | 3.2.2 | MIT | `node_modules/@types/d3-array/` LICENSE |
| @types/d3-axis | 3.0.6 | MIT | `node_modules/@types/d3-axis/` LICENSE |
| @types/d3-brush | 3.0.6 | MIT | `node_modules/@types/d3-brush/` LICENSE |
| @types/d3-chord | 3.0.6 | MIT | `node_modules/@types/d3-chord/` LICENSE |
| @types/d3-color | 3.1.3 | MIT | `node_modules/@types/d3-color/` LICENSE |
| @types/d3-contour | 3.0.6 | MIT | `node_modules/@types/d3-contour/` LICENSE |
| @types/d3-delaunay | 6.0.4 | MIT | `node_modules/@types/d3-delaunay/` LICENSE |
| @types/d3-dispatch | 3.0.7 | MIT | `node_modules/@types/d3-dispatch/` LICENSE |
| @types/d3-drag | 3.0.7 | MIT | `node_modules/@types/d3-drag/` LICENSE |
| @types/d3-dsv | 3.0.7 | MIT | `node_modules/@types/d3-dsv/` LICENSE |
| @types/d3-ease | 3.0.2 | MIT | `node_modules/@types/d3-ease/` LICENSE |
| @types/d3-fetch | 3.0.7 | MIT | `node_modules/@types/d3-fetch/` LICENSE |
| @types/d3-force | 3.0.10 | MIT | `node_modules/@types/d3-force/` LICENSE |
| @types/d3-format | 3.0.4 | MIT | `node_modules/@types/d3-format/` LICENSE |
| @types/d3-geo | 3.1.1 | MIT | `node_modules/@types/d3-geo/` LICENSE |
| @types/d3-hierarchy | 3.1.7 | MIT | `node_modules/@types/d3-hierarchy/` LICENSE |
| @types/d3-interpolate | 3.0.4 | MIT | `node_modules/@types/d3-interpolate/` LICENSE |
| @types/d3-path | 3.1.1 | MIT | `node_modules/@types/d3-path/` LICENSE |
| @types/d3-polygon | 3.0.2 | MIT | `node_modules/@types/d3-polygon/` LICENSE |
| @types/d3-quadtree | 3.0.6 | MIT | `node_modules/@types/d3-quadtree/` LICENSE |
| @types/d3-random | 3.0.4 | MIT | `node_modules/@types/d3-random/` LICENSE |
| @types/d3-scale | 4.0.9 | MIT | `node_modules/@types/d3-scale/` LICENSE |
| @types/d3-scale-chromatic | 3.1.0 | MIT | `node_modules/@types/d3-scale-chromatic/` LICENSE |
| @types/d3-selection | 3.0.12 | MIT | `node_modules/@types/d3-selection/` LICENSE |
| @types/d3-shape | 3.2.0 | MIT | `node_modules/@types/d3-shape/` LICENSE |
| @types/d3-time | 3.0.4 | MIT | `node_modules/@types/d3-time/` LICENSE |
| @types/d3-time-format | 4.0.3 | MIT | `node_modules/@types/d3-time-format/` LICENSE |
| @types/d3-timer | 3.0.2 | MIT | `node_modules/@types/d3-timer/` LICENSE |
| @types/d3-transition | 3.0.9 | MIT | `node_modules/@types/d3-transition/` LICENSE |
| @types/d3-zoom | 3.0.9 | MIT | `node_modules/@types/d3-zoom/` LICENSE |
| @types/debug | 4.1.13 | MIT | `node_modules/@types/debug/` LICENSE |
| @types/geojson | 7946.0.16 | MIT | `node_modules/@types/geojson/` LICENSE |
| @types/mdast | 4.0.4 | MIT | `node_modules/@types/mdast/` LICENSE |
| @types/ms | 2.1.0 | MIT | `node_modules/@types/ms/` LICENSE |
| @types/react | 19.3.0 | MIT | `node_modules/@types/react/` LICENSE |
| @types/trusted-types | 2.0.7 | MIT | `node_modules/@types/trusted-types/` LICENSE |
| @types/unist | 3.0.3 | MIT | `node_modules/@types/unist/` LICENSE |
| @upsetjs/venn.js | 2.0.0 | MIT | `node_modules/@upsetjs/venn.js/` LICENSE |
| bail | 2.0.2 | MIT | `node_modules/bail/` license |
| ccount | 2.0.1 | MIT | `node_modules/ccount/` license |
| character-entities | 2.0.2 | MIT | `node_modules/character-entities/` license |
| chevrotain | 13.2.0 | Apache-2.0 | `node_modules/chevrotain/` LICENSE.txt |
| commander | 7.2.0 | MIT | `node_modules/commander/` LICENSE |
| commander | 15.1.0 | MIT | `node_modules/katex/node_modules/commander/` LICENSE |
| cose-base | 1.0.3 | MIT | `node_modules/cose-base/` LICENSE |
| cose-base | 2.2.0 | MIT | `node_modules/cytoscape-fcose/node_modules/cose-base/` LICENSE |
| csstype | 3.2.3 | MIT | `node_modules/csstype/` LICENSE |
| cytoscape | 3.34.4 | MIT | `node_modules/cytoscape/` LICENSE, license-update.mjs |
| cytoscape-cose-bilkent | 4.1.0 | MIT | `node_modules/cytoscape-cose-bilkent/` LICENSE |
| cytoscape-fcose | 2.2.0 | MIT | `node_modules/cytoscape-fcose/` LICENSE |
| d3 | 7.9.2 | ISC | `node_modules/d3/` LICENSE |
| d3-array | 2.12.1 | BSD-3-Clause | `node_modules/d3-sankey/node_modules/d3-array/` LICENSE |
| d3-array | 3.2.5 | ISC | `node_modules/d3-array/` LICENSE |
| d3-axis | 3.0.1 | ISC | `node_modules/d3-axis/` LICENSE |
| d3-brush | 3.0.1 | ISC | `node_modules/d3-brush/` LICENSE |
| d3-chord | 3.0.2 | ISC | `node_modules/d3-chord/` LICENSE |
| d3-color | 3.1.1 | ISC | `node_modules/d3-color/` LICENSE |
| d3-contour | 4.0.3 | ISC | `node_modules/d3-contour/` LICENSE |
| d3-delaunay | 6.0.6 | ISC | `node_modules/d3-delaunay/` LICENSE |
| d3-dispatch | 3.0.2 | ISC | `node_modules/d3-dispatch/` LICENSE |
| d3-drag | 3.0.1 | ISC | `node_modules/d3-drag/` LICENSE |
| d3-dsv | 3.0.2 | ISC | `node_modules/d3-dsv/` LICENSE |
| d3-ease | 3.0.2 | BSD-3-Clause | `node_modules/d3-ease/` LICENSE |
| d3-fetch | 3.0.2 | ISC | `node_modules/d3-fetch/` LICENSE |
| d3-force | 3.0.1 | ISC | `node_modules/d3-force/` LICENSE |
| d3-format | 3.1.3 | ISC | `node_modules/d3-format/` LICENSE |
| d3-geo | 3.1.2 | ISC | `node_modules/d3-geo/` LICENSE |
| d3-hierarchy | 3.1.3 | ISC | `node_modules/d3-hierarchy/` LICENSE |
| d3-interpolate | 3.0.2 | ISC | `node_modules/d3-interpolate/` LICENSE |
| d3-path | 1.0.9 | BSD-3-Clause | `node_modules/d3-sankey/node_modules/d3-path/` LICENSE |
| d3-path | 3.1.1 | ISC | `node_modules/d3-path/` LICENSE |
| d3-polygon | 3.0.2 | ISC | `node_modules/d3-polygon/` LICENSE |
| d3-quadtree | 3.0.2 | ISC | `node_modules/d3-quadtree/` LICENSE |
| d3-random | 3.0.2 | ISC | `node_modules/d3-random/` LICENSE |
| d3-sankey | 0.12.3 | BSD-3-Clause | `node_modules/d3-sankey/` LICENSE |
| d3-scale | 4.0.3 | ISC | `node_modules/d3-scale/` LICENSE |
| d3-scale-chromatic | 3.1.1 | ISC | `node_modules/d3-scale-chromatic/` LICENSE |
| d3-selection | 3.0.1 | ISC | `node_modules/d3-selection/` LICENSE |
| d3-shape | 1.3.7 | BSD-3-Clause | `node_modules/d3-sankey/node_modules/d3-shape/` LICENSE |
| d3-shape | 3.2.1 | ISC | `node_modules/d3-shape/` LICENSE |
| d3-time | 3.1.1 | ISC | `node_modules/d3-time/` LICENSE |
| d3-time-format | 4.1.1 | ISC | `node_modules/d3-time-format/` LICENSE |
| d3-timer | 3.0.2 | ISC | `node_modules/d3-timer/` LICENSE |
| d3-transition | 3.0.2 | ISC | `node_modules/d3-transition/` LICENSE |
| d3-zoom | 3.0.1 | ISC | `node_modules/d3-zoom/` LICENSE |
| dagre-d3-es | 7.0.14 | MIT | `node_modules/dagre-d3-es/` LICENSE.md |
| dayjs | 1.11.23 | MIT | `node_modules/dayjs/` LICENSE |
| debug | 4.4.3 | MIT | `node_modules/debug/` LICENSE |
| decode-named-character-reference | 1.3.0 | MIT | `node_modules/decode-named-character-reference/` license |
| delaunator | 5.1.0 | ISC | `node_modules/delaunator/` LICENSE |
| dequal | 2.0.3 | MIT | `node_modules/dequal/` license |
| devlop | 1.1.0 | MIT | `node_modules/devlop/` license |
| dompurify | 3.5.1 | (MPL-2.0 OR Apache-2.0) | `node_modules/dompurify/` LICENSE, LICENSE-MPL |
| elkjs | 0.12.1 | EPL-2.0 OR GPL-3.0-or-later | `node_modules/elkjs/` LICENSE.md |
| es-toolkit | 1.53.2 | MIT | `node_modules/es-toolkit/` LICENSE, NOTICE |
| escape-string-regexp | 5.0.0 | MIT | `node_modules/escape-string-regexp/` license |
| extend | 3.0.2 | MIT | `node_modules/extend/` LICENSE |
| hachure-fill | 0.5.2 | MIT | `node_modules/hachure-fill/` LICENSE |
| iconv-lite | 0.6.3 | MIT | `node_modules/iconv-lite/` LICENSE |
| import-meta-resolve | 4.2.0 | MIT | `node_modules/import-meta-resolve/` license |
| internmap | 1.0.1 | ISC | `node_modules/d3-sankey/node_modules/internmap/` LICENSE |
| internmap | 2.0.3 | ISC | `node_modules/internmap/` LICENSE |
| is-plain-obj | 4.1.0 | MIT | `node_modules/is-plain-obj/` license |
| katex | 0.18.10 | MIT | `node_modules/katex/` LICENSE |
| khroma | 2.1.0 | *(none declared)* → MIT (license file) | `node_modules/khroma/` license |
| layout-base | 1.0.2 | MIT | `node_modules/layout-base/` LICENSE |
| layout-base | 2.0.1 | MIT | `node_modules/cytoscape-fcose/node_modules/layout-base/` LICENSE |
| lodash-es | 4.18.1 | MIT | `node_modules/lodash-es/` LICENSE |
| longest-streak | 3.1.0 | MIT | `node_modules/longest-streak/` license |
| lucide-react | 1.70.0 | ISC | `node_modules/lucide-react/` LICENSE |
| markdown-table | 3.1.0 | MIT | `node_modules/markdown-table/` license |
| marked | 16.4.2 | MIT | `node_modules/marked/` LICENSE.md |
| mdast-util-find-and-replace | 3.0.4 | MIT | `node_modules/mdast-util-find-and-replace/` license |
| mdast-util-from-markdown | 2.1.0 | MIT | `node_modules/mdast-util-from-markdown/` license |
| mdast-util-gfm | 3.1.0 | MIT | `node_modules/mdast-util-gfm/` license |
| mdast-util-gfm-autolink-literal | 2.1.0 | MIT | `node_modules/mdast-util-gfm-autolink-literal/` license |
| mdast-util-gfm-footnote | 2.1.0 | MIT | `node_modules/mdast-util-gfm-footnote/` license |
| mdast-util-gfm-strikethrough | 2.0.1 | MIT | `node_modules/mdast-util-gfm-strikethrough/` license |
| mdast-util-gfm-table | 2.0.1 | MIT | `node_modules/mdast-util-gfm-table/` license |
| mdast-util-gfm-task-list-item | 2.0.1 | MIT | `node_modules/mdast-util-gfm-task-list-item/` license |
| mdast-util-phrasing | 4.1.0 | MIT | `node_modules/mdast-util-phrasing/` license |
| mdast-util-to-markdown | 2.2.3 | MIT | `node_modules/mdast-util-to-markdown/` license |
| mdast-util-to-string | 4.0.0 | MIT | `node_modules/mdast-util-to-string/` license |
| mermaid | 12.3.0 | MIT | `node_modules/mermaid/` LICENSE |
| micromark | 4.0.3 | MIT | `node_modules/micromark/` license |
| micromark-core-commonmark | 2.0.4 | MIT | `node_modules/micromark-core-commonmark/` license |
| micromark-extension-gfm | 3.0.0 | MIT | `node_modules/micromark-extension-gfm/` license |
| micromark-extension-gfm-autolink-literal | 2.1.0 | MIT | `node_modules/micromark-extension-gfm-autolink-literal/` license |
| micromark-extension-gfm-footnote | 2.1.0 | MIT | `node_modules/micromark-extension-gfm-footnote/` license |
| micromark-extension-gfm-strikethrough | 2.1.0 | MIT | `node_modules/micromark-extension-gfm-strikethrough/` license |
| micromark-extension-gfm-table | 2.1.2 | MIT | `node_modules/micromark-extension-gfm-table/` license |
| micromark-extension-gfm-tagfilter | 2.0.0 | MIT | `node_modules/micromark-extension-gfm-tagfilter/` license |
| micromark-extension-gfm-task-list-item | 2.1.0 | MIT | `node_modules/micromark-extension-gfm-task-list-item/` license |
| micromark-factory-destination | 2.0.1 | MIT | `node_modules/micromark-factory-destination/` license |
| micromark-factory-label | 2.0.1 | MIT | `node_modules/micromark-factory-label/` license |
| micromark-factory-space | 2.1.0 | MIT | `node_modules/micromark-factory-space/` license |
| micromark-factory-title | 2.0.1 | MIT | `node_modules/micromark-factory-title/` license |
| micromark-factory-whitespace | 2.0.1 | MIT | `node_modules/micromark-factory-whitespace/` license |
| micromark-util-character | 2.1.1 | MIT | `node_modules/micromark-util-character/` license |
| micromark-util-chunked | 2.0.1 | MIT | `node_modules/micromark-util-chunked/` license |
| micromark-util-classify-character | 2.0.1 | MIT | `node_modules/micromark-util-classify-character/` license |
| micromark-util-combine-extensions | 2.0.1 | MIT | `node_modules/micromark-util-combine-extensions/` license |
| micromark-util-decode-numeric-character-reference | 2.0.2 | MIT | `node_modules/micromark-util-decode-numeric-character-reference/` license |
| micromark-util-decode-string | 2.0.1 | MIT | `node_modules/micromark-util-decode-string/` license |
| micromark-util-edit-map | 1.0.0 | MIT | `node_modules/micromark-util-edit-map/` license |
| micromark-util-encode | 2.0.1 | MIT | `node_modules/micromark-util-encode/` license |
| micromark-util-html-tag-name | 2.0.1 | MIT | `node_modules/micromark-util-html-tag-name/` license |
| micromark-util-normalize-identifier | 2.0.1 | MIT | `node_modules/micromark-util-normalize-identifier/` license |
| micromark-util-resolve-all | 2.0.1 | MIT | `node_modules/micromark-util-resolve-all/` license |
| micromark-util-sanitize-uri | 2.0.1 | MIT | `node_modules/micromark-util-sanitize-uri/` license |
| micromark-util-subtokenize | 2.1.0 | MIT | `node_modules/micromark-util-subtokenize/` license |
| micromark-util-symbol | 2.0.1 | MIT | `node_modules/micromark-util-symbol/` license |
| micromark-util-types | 2.0.3 | MIT | `node_modules/micromark-util-types/` license |
| ms | 2.1.3 | MIT | `node_modules/ms/` license.md |
| package-manager-detector | 1.9.0 | MIT | `node_modules/package-manager-detector/` LICENSE |
| path-data-parser | 0.1.0 | MIT | `node_modules/path-data-parser/` LICENSE |
| points-on-curve | 0.2.0 | MIT | `node_modules/points-on-curve/` LICENSE |
| points-on-path | 0.2.1 | MIT | `node_modules/points-on-path/` LICENSE |
| react | 19.3.1 | MIT | `node_modules/react/` LICENSE |
| react-dom | 19.3.1 | MIT | `node_modules/react-dom/` LICENSE |
| remark-gfm | 4.0.1 | MIT | `node_modules/remark-gfm/` license |
| remark-parse | 11.0.0 | MIT | `node_modules/remark-parse/` license |
| remark-stringify | 11.0.0 | MIT | `node_modules/remark-stringify/` license |
| robust-predicates | 3.0.3 | Unlicense | `node_modules/robust-predicates/` LICENSE |
| roughjs | 4.6.6 | MIT | `node_modules/roughjs/` LICENSE |
| rw | 1.3.3 | BSD-3-Clause | `node_modules/rw/` LICENSE |
| safer-buffer | 2.1.2 | MIT | `node_modules/safer-buffer/` LICENSE |
| scheduler | 0.28.0 | MIT | `node_modules/scheduler/` LICENSE |
| stylis | 4.4.0 | MIT | `node_modules/stylis/` LICENSE |
| tinyexec | 1.3.1 | MIT | `node_modules/tinyexec/` LICENSE |
| trough | 2.2.0 | MIT | `node_modules/trough/` license |
| ts-dedent | 2.3.0 | MIT | `node_modules/ts-dedent/` LICENSE |
| unified | 11.0.5 | MIT | `node_modules/unified/` license |
| unist-util-is | 6.0.1 | MIT | `node_modules/unist-util-is/` license |
| unist-util-stringify-position | 4.0.0 | MIT | `node_modules/unist-util-stringify-position/` license |
| unist-util-visit | 5.2.0 | MIT | `node_modules/unist-util-visit/` license |
| unist-util-visit-parents | 6.1.0 | MIT | `node_modules/unist-util-visit-parents/` license |
| vfile | 6.0.3 | MIT | `node_modules/vfile/` license |
| vfile-message | 4.0.4 | MIT | `node_modules/vfile-message/` license |
| yaml | 2.9.1 | ISC | `node_modules/yaml/` LICENSE |
| zwitch | 2.0.4 | MIT | `node_modules/zwitch/` license |

Checked on the installed tree: for each of the 192 entries the `license` field of the installed `package.json` equals the lockfile value, and a license file is present in every package. **Not checked:** the copyright holder named in each license file (only those in §3 were read individually); upstream repositories (no network access was used).
確認済み: 192 件すべてで、インストール済み `package.json` の license 欄がロックファイルと一致し、ライセンスファイルが存在すること。**未確認**: §3 以外の個別ライセンスファイルの権利者名の精査、上流リポジトリとの照合（外部通信は行っていません）。

## 3. Packages that need individual attention / 個別確認が必要なパッケージ

### 3.1 elkjs 0.12.1 — `EPL-2.0 OR GPL-3.0-or-later` (choice)
- Facts checked in the installed package: `license` is `EPL-2.0 OR GPL-3.0-or-later`; the file `LICENSE.md` is the Eclipse Public License v2.0 text (including the "Secondary License" provisions and Exhibit A); `lib/main.js` carries the header `Copyright (c) 2021 Kiel University and others`.
- **Adopted choice for ANDW: EPL-2.0** (not the GPL alternative). ANDW does not modify elkjs.
- **Open (not resolved):** how EPL-2.0 §3 (making source code available when the Program is distributed in object-code form) is to be satisfied when a built ANDW binary contains a bundled/minified copy of elkjs, and whether the GWT-compiled `lib/main.js` is itself "Source Code" for this purpose. A binary distribution must be accompanied by a pointer to the elkjs source and a copy of the EPL-2.0 text; the v0.1.1 installer does not include them; they are provided separately as supplementary files on its Release page (§1). The source of elkjs is published at https://github.com/kieler/elkjs (ANDW uses version 0.12.1).
  未解決: バイナリ配布時の EPL-2.0 §3（ソースコードの入手方法の提示）の充足方法と、GWT 生成の `lib/main.js` が「ソースコード」にあたるか。

### 3.2 dompurify 3.5.1 — `MPL-2.0 OR Apache-2.0` (choice)
- Facts checked: the package contains `LICENSE` (Apache License 2.0 text; its copyright line is the unfilled template `Copyright [yyyy] [name of copyright owner]`) and `LICENSE-MPL` (Mozilla Public License 2.0 text). `package.json` author: Dr.-Ing. Mario Heiderich, Cure53. **No `NOTICE` file** exists in the installed package.
- **Adopted choice for ANDW: Apache-2.0.** Because the installed package has no NOTICE file, there is no NOTICE content to carry forward under Apache-2.0 §4(d) for this version; the root of the upstream repository at tag 3.5.1 has no NOTICE file either (checked 2026-12-12). The published v0.1.1 installer contains 3.4.17, not this version. The Apache-2.0 text and the author attribution must be retained in any distribution.

### 3.3 khroma 2.1.0 — no SPDX field; the license is MIT
- The `license` field is **absent** in `package-lock.json` and in the installed `package.json`. A missing identifier is not the same as having no license.
- The installed package contains the file `license` with the full MIT License text, `Copyright (c) 2019-present Fabio Spampinato, Andrew Maney`. ANDW treats khroma as **MIT** on the strength of that file. Upstream was not checked (unverified).

### 3.4 robust-predicates 3.0.3 — Unlicense
- Public-domain dedication (the Unlicense); the installed `LICENSE` begins "This is free and unencumbered software released into the public domain." No attribution requirement.

### 3.5 es-toolkit 1.53.2 — MIT with a NOTICE
- The package contains `LICENSE` (MIT, `Copyright (c) 2024 Viva Republica, Inc.`) **and a `NOTICE` file**: parts of the test suite and of `es-toolkit/compat` are derived from Lodash (MIT; OpenJS Foundation and other contributors; based on Underscore.js). The NOTICE must travel with the package in any distribution.

### 3.6 Other families
- **chevrotain family (6 packages, Apache-2.0):** `LICENSE.txt` is the Apache License 2.0 text; the copyright line in that file is the unfilled template; no `NOTICE` file in these packages. Holder names were not individually verified.
- **BSD-3-Clause (6):** d3-ease, d3-sankey, d3-array 2.12.1, d3-path 1.0.9, d3-shape 1.3.7 and rw — each has its own `LICENSE`; the holder, conditions and disclaimer of the BSD-3-Clause notice must be retained.
- **Two versions installed** of commander, cose-base, layout-base, d3-array, d3-path, d3-shape and internmap (the nested copies are listed separately in §2).
- **`@types/trusted-types`** is the only entry flagged optional (type declarations only).

## 4. Bundled fonts / 同梱フォント

Both font families are licensed under the **SIL Open Font License 1.1 (OFL)**, declare **no Reserved Font Name**, and are not sold separately. The OFL texts and the notice file are kept as published in `src/renderer/public/licenses/` (copied into the app's `licenses` folder at build time; after `npm run build`, the copies in `dist/renderer/licenses/` were byte-identical to these files when checked on 2026-11-28).

### 4.1 JetBrains Mono NL 2.304 (code font)
- Files: `src/renderer/fonts/JetBrainsMonoNL-Regular.ttf` and `JetBrainsMonoNL-Bold.ttf` — static TTFs from the official release v2.304, **unmodified** (no subsetting, no format conversion, no renaming, no glyph editing).
  SHA-256: Regular `fb3b2575d7b0657359707993288f12a7360344d39387bb26050e276d61f6bd2a`, Bold `0198e841824025f8876e5c297f0b9b497ee8d6eb9969710a3328e1303f996ec3`.
- License text: `src/renderer/public/licenses/OFL-JetBrainsMono.txt` (the upstream `OFL.txt`, unmodified). Notice file: `src/renderer/public/licenses/FONT-NOTICES.txt`.
- **Two copyright notices are kept exactly as published; neither was edited:**
  1. `Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)` — first line of the upstream OFL.txt.
  2. `Copyright 2020 The JetBrains Mono NL Project Authors (https://github.com/JetBrains/JetBrainsMonoNL)` — embedded in each font file (name table, nameID 0). **The repository URL in this embedded notice returned HTTP 404 when checked (2026-11-21).**
- **Difference between the notices:** the project name differs between the two notices ("JetBrains Mono" vs "JetBrains Mono NL"), and the URL in the embedded notice is not available. ANDW ships the files unmodified together with the full OFL text and both notices.
- "JetBrains Mono" is a trademark of JetBrains s.r.o. (font name table, nameID 7); ANDW does not use it to promote the product.

### 4.2 BIZ UDPGothic 1.051 (Japanese text font)
- Files: `src/renderer/fonts/BIZUDPGothic-Regular.subset.woff` and `BIZUDPGothic-Bold.subset.woff`.
  SHA-256: Regular `3cdb32b0eea9ba8b3d121aa9cc97592f78ed60cabb6199cec46603483ec14be6`, Bold `63a247024acddeba0b1a51d419c2062ed7cdae394f025e50050ac0995b203fb7`.
- **These files are modified versions** of the original font: **subsets** (cp932 plus Latin/Greek/Cyrillic/symbols, 8,744 glyphs) converted to **WOFF**. Under the OFL FAQ, subsetting and format conversion count as modification. With no Reserved Font Name, modification is permitted provided the OFL text and copyright notice are kept and the result stays under the OFL. The family name in both files is "BIZ UDPGothic" (nameID 1). The glyph outlines of the subset files were **not** compared with the original font.
- License text: `src/renderer/public/licenses/OFL-BIZUDPGothic.txt` (as obtained from the upstream distribution). Embedded notice (nameID 0, read from the name table of both files): `Copyright 2022 The BIZ UDGothic Project Authors (https://github.com/googlefonts/morisawa-biz-ud-gothic)`; version string `Version 1.051`; "BIZ UDPGothic is a trademark of Morisawa Inc." (nameID 7).
- **Difference between the notices:** the first line of `OFL-BIZUDPGothic.txt` names the same holder ("The BIZ UDGothic Project Authors") but gives a different repository URL (`…/morisawa-biz-ud-mincho`) from the one embedded in the font files (`…/morisawa-biz-ud-gothic`). Both texts are kept as received and were not edited. The `OFL.txt` published upstream (`google/fonts`, `ofl/bizudpgothic/OFL.txt`, and `googlefonts/morisawa-biz-ud-gothic`, `OFL.txt`; checked 2026-11-28) has the same first line (`…/morisawa-biz-ud-mincho`).
- `FONT-NOTICES.txt` describes both fonts, including this subset/modification statement for BIZ UDPGothic.

## 5. Electron and Chromium / Electron・Chromium

- ANDW runs on **Electron 45.2.3**, a `devDependency` (so it is **not** in §2 or in `npm sbom --omit=dev`). Electron is MIT-licensed (`Copyright (c) Electron contributors`, `Copyright (c) 2013-2020 GitHub Inc.`); the installed Electron distribution contains `LICENSE` and `LICENSES.chromium.html` (about 5.7 MB, the notices of Chromium and its bundled third-party components).
- **Source-only distribution (this repository):** Electron is not included; it is fetched from npm at build time under its own terms.
- **Binary distribution (Windows installer, from 0.1.1):** the installed folder contains Electron and Chromium. It ships Electron's `LICENSE` (as `LICENSE.electron.txt`) and `LICENSES.chromium.html`, together with ANDW's `LICENSE` (as `LICENSE.ANDW.txt`) and this file, next to `ANDW.exe`; the bundled-font notices are inside `resources/app.asar` (`dist/renderer/licenses/`). Their presence is checked on every build by `scripts/check-installer.mjs`. The contents of `LICENSES.chromium.html` were not reviewed individually.
  バイナリ配布（Windows インストーラー、0.1.1 から）：上記のライセンスのファイルを同梱し、ビルドのたびに存在を検査しています。

### 5.1 Installer tooling / インストーラーの作成ツール
- The installer is built with **electron-builder 26.18.0** (MIT, a `devDependency`; not part of the application). The installer executable itself contains the **NSIS** installer runtime and plug-ins, fetched by electron-builder at build time. NSIS is under the zlib/libpng license (its compression modules: zlib — zlib/libpng; bzip2 — bzip2 license; LZMA — CPL 1.0), per the `LICENSE` of the NSIS bundle electron-builder used.
- **Plug-ins compiled into the installer** (confirmed from makensis' own `-V4` output, 2026-11-30): installer — `StdUtils`, `System`, `UAC`, `nsDialogs`, `nsExec`, `nsis7z`; uninstaller — `StdUtils`, `System`, `UAC`, `nsDialogs`, `nsExec` (confirmed 2026-12-14 by unpacking the built 0.1.2 installer). `System`, `nsDialogs` and `nsExec` come with NSIS (zlib/libpng). The other three are third-party. (0.1.1 also contained the `WinShell` plug-in; see below. `UAC` is also in 0.1.1 but was missing from this list.)
  - **Binary match (2026-11-30):** the third-party DLLs in the installer (then including `WinShell`) are byte-identical to the DLLs in their upstream archives, each downloaded from the URL recorded by electron-builder-binaries and matching its recorded SHA-256 (StdUtils.2018-10-27.zip, Nsis7z_19.00.7z, WinShell.zip), and to those in the electron-builder-binaries `nsis@2.0.4` bundle. They are unmodified. ANDW does not rebuild them from source.
  - `StdUtils` 1.14 (file version 1.1.4.0, built 2018-10-27) — Copyright (C) 2004-2018 LoRd_MuldeR — **GNU LGPL 2.1 or later**, with the author's clarification that an installer using the unmodified DLL through the plug-in interface is a "work that uses the Library" (LGPL_CLARIFICATION.txt). The upstream archive (https://github.com/lordmulder/stdutils/releases/download/1.14/StdUtils.2018-10-27.zip) contains LGPL.txt, the clarification and the complete sources; the sources include blake2 (CC0 1.0) and rhash (RHash License).
  - `nsis7z` 19.00 — by Nik Medved, Marek Mizanin and Stuart Welch, using 7-Zip source code by Igor Pavlov. The upstream archive (https://nsis.sourceforge.io/mediawiki/images/6/69/Nsis7z_19.00.7z) contains only the plug-in's own source files and an LZMA SDK (public-domain) license text; the 7-Zip C++ code it compiles is under the GNU LGPL (https://www.7-zip.org/license.txt: binary redistributions "must reproduce related license information"). Its project file compiles no RAR, ZSTD, LZFSE or XXH64 code. Of the 361 sources listed in its project, 18 are in the plug-in archive and 342 in the official 7-Zip 19.00 source `7z1900-src.7z`; the remaining one is a listed header that is absent and not compiled; per 7-Zip 19.00's `DOC/License.txt`, the compiled files are GNU LGPL or public domain (the Rar* files under the unRAR restriction and the BSD LzfseDecoder are not compiled).
  - `UAC` — by Anders — stated license: zlib (https://nsis.sourceforge.io/UAC_plug-in). The DLL has no version or copyright information; it is identical to the x86-unicode DLL in the author's `UAC.zip` 0.2.4c (Copyright (C) Anders Kjersem).
  - `WinShell` (2012-10-05, by Anders) — **not included from 0.1.2.** The published 0.1.1 installer contains it; the only statement found is "License: Freeware" (https://nsis.sourceforge.io/WinShell_plug-in), so permission to redistribute it is not confirmed. From 0.1.2 its work (shortcut AppUserModelID, unpinning, Jump List removal) is done by `scripts/nsis/andwShell.nsh` (MIT) through NSIS's `System` plug-in and bundled headers; see [docs/installer/INSTALLER_LICENSES.md](docs/installer/INSTALLER_LICENSES.md) §3.
- **Notices shipped (from 0.1.1):** the notices and license texts for these parts are installed in `licenses/installer/` next to `ANDW.exe`: `INSTALLER-THIRD-PARTY-NOTICES.txt`, `NSIS-COPYING.txt`, `LGPL-2.1.txt`, `StdUtils-LGPL_CLARIFICATION.txt`, `StdUtils-blake2-COPYING.txt`, `StdUtils-rhash-COPYING.txt`, `7-Zip-19.00-License.txt` (the third-party texts are byte-identical copies of the upstream files). The unmodified source archives `StdUtils.2018-10-27.zip`, `Nsis7z_19.00.7z` and `7z1900-src.7z`, with `SHA256SUMS.txt`, are prepared by `npm run dist:win:sources` and are offered at the same place as the installer, on its GitHub Release page.

### 5.2 FFmpeg (`ffmpeg.dll`)

- ANDW uses libraries from the FFmpeg project under the **LGPL 2.1 or later**: the `ffmpeg.dll` of Electron's official non-proprietary-codec build for 45.2.3 (`ffmpeg-v45.2.3-win32-x64.zip`, pinned in `third-party/ffmpeg.json`; it replaces the DLL of the default Electron zip while packaging), unmodified by ANDW. It has no H.264 / AAC decoder; `ANDW.exe` (Chromium) still contains other codec code such as OpenH264. Notice, source and replacement: `FFMPEG-NOTICE.txt` next to `ANDW.exe`.
- The DLL also contains Opus (BSD-3-Clause), libc++ and compiler-rt (Apache-2.0 with LLVM exception).
- Source: `ffmpeg-source-electron-45.2.3-fb6a3449.tar`, offered where the installer is distributed.

## 6. Development dependencies / 開発時依存

417 packages are dev-only (MIT 302 / ISC 37 / Apache-2.0 33 / MPL-2.0 12 / BSD-3-Clause 11 / BlueOak-1.0.0 9 / BSD-2-Clause 7 / one each of Python-2.0, WTFPL, "WTFPL OR ISC", "(WTFPL OR MIT)", 0BSD and "(MIT OR CC0-1.0)", per the `license` fields in `package-lock.json` / installed `package.json`, 2026-11-30). The increase from 153 comes from adding electron-builder 26.18.0 for the installer build. They are not part of the application — the packaged `app.asar` contains no `node_modules` (checked by `scripts/check-installer.mjs`) — and are not listed individually; their license files were not reviewed. The runtime list in §2 (192 entries) is unchanged.

## 7. Verification, SBOM coverage and regeneration / 検証・SBOM の網羅性・再生成

Method (2026-11-23, npm 12.0.2, lockfileVersion 3, no extra tool installed):
- The §2 list is built from the lockfile entries not flagged `dev` (192 entries, 185 distinct names; 7 names exist in two versions), reading the installed `package.json` and license files of each.
- `npm ls --omit=dev --all --package-lock-only` lists the same **192** name@version pairs.
- `npm sbom --sbom-format cyclonedx --omit=dev --package-lock-only` (CycloneDX 1.5) lists **184** components — **8 fewer**. The eight are `@types/mdast 4.0.4`, `@types/react 19.3.0`, `@types/unist 3.0.3`, `csstype 3.2.3`, `debug 4.4.3`, `ms 2.1.3`, `tinyexec 1.3.1` and `yaml 2.9.1`. All eight are in the production dependency graph (`yaml` is a direct production dependency of ANDW). Five of them (`@types/mdast`, `@types/react`, `debug`, `tinyexec`, `yaml`) are **also** reached through a dev-only dependency edge, and the other three (`@types/unist`, `csstype`, `ms`) are reached only through those five. The data are consistent with `npm sbom --omit=dev` dropping packages that also have a dev edge, but **the cause inside npm was not confirmed.**
- **Consequence:** the `npm sbom --omit=dev` output must **not** be used as the complete production license list for this version. Use the lockfile / `npm ls --omit=dev --all` list as in §2; all eight packages are included there.
- Regenerate: (1) `npm ci`; (2) `npm ls --omit=dev --all --package-lock-only --json` for the package list; (3) read each package's `license` field and license/notice files under `node_modules`; (4) compare with §2 and update this file whenever `package-lock.json` changes.
- **Not done:** a scan of a built binary, a dedicated license scanner, and a network check of upstream repositories.
