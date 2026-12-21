# Architecture Decision Record（主要な設計判断）

本書は、ANDWの主要な設計判断を**抜粋して再構成**したものです。番号は開発時の採番をそのまま維持しているため、**欠番があります**（本書に載せていない判断は、公開版では省略しています）。各判断は、ソースコードのコメントからの参照（`ADR-xxx`）と対応します。

## 一覧（本書に収録する判断）
| ID | 決定 | 状態 |
|---|---|---|
| [ADR-001](#adr-001) | 名称はANDW（アンドゥ） | 決定（仮称） |
| [ADR-002](#adr-002) | ドキュメント特化型 | 決定 |
| [ADR-003](#adr-003) | 定義ファイルはANDW.md | 決定 |
| [ADR-004](#adr-004) | Markdown正本＋リアルタイム監視 | 決定 |
| [ADR-006](#adr-006) | PDF・静的HTMLは同一ASTを利用 | 決定 |
| [ADR-010](#adr-010) | Windows/Electron先行 | 提案 |
| [ADR-012](#adr-012) | ANDW.md未登録でもQuick View | 決定 |
| [ADR-013](#adr-013) | Tailwindを採用せず、CSS Custom Properties＋プレーンCSS | 提案（実装済み） |
| [ADR-014](#adr-014) | 独自スキーム`andw-app://bundle/`で配信、CSPをヘッダで付与 | 提案（実装済み） |
| [ADR-015](#adr-015) | unified/remarkでmdastを作り、自前のReactレンダラで描画 | 提案（実装済み） |
| [ADR-016](#adr-016) | ANDW.mdの構造エラーと個別パス不正の扱いの分離 | 提案（要レビュー） |
| [ADR-017](#adr-017) | 標準テーマはANDW独自の`--andw-*`トークンで定義 | 提案 |
| [ADR-019](#adr-019) | Mermaid描画は隔離したsandbox iframe内で行う | 決定（実装済み） |
| [ADR-020](#adr-020) | 画像はPNG/JPEG/GIF/WEBPのみ、rootバウンドな相対パスのみ | 決定（実装済み） |
| [ADR-021](#adr-021) | Mermaid描画要求の一意idと、タイムアウト時のiframe破棄 | 決定（実装済み） |
| [ADR-022](#adr-022) | Mermaidに`maxTextSize`/`maxEdges`の上限を設定 | 決定（実装済み） |
| [ADR-023](#adr-023) | realpath→open間のTOCTOUへの追加の原子性保証は行わない | 決定（脅威モデルとして許容） |
| [ADR-024](#adr-024) | role／カテゴリ／タグの区別と、カテゴリ・タグの保存先 | 決定 |
| [ADR-027](#adr-027) | Mermaidはテーマ連動（検証済みの8色を添付） | 決定 |
| [ADR-028](#adr-028) | 文書内の裸の相対パスをリンク候補として検出 | 決定 |
| [ADR-029](#adr-029) | 戻る/進む、パンくず | 決定 |
| [ADR-036](#adr-036) | ファイル監視は依存を増やさず`fs.watch`を採用 | 決定 |
| [ADR-040](#adr-040) | Git履歴の読取表示 | 決定 |
| [ADR-041](#adr-041) | Git版間の差分ビュー | 決定 |
| [ADR-043](#adr-043) | 過去版の文書への復元 | 決定 |
| [ADR-044](#adr-044) | 標準4テーマ・追加6テーマの保全・フォント同梱・狭い画面のソースペイン | 決定 |
| [ADR-047](#adr-047) | ANDW.mdの新規作成（読取専用の唯一の追加例外） | 決定 |
| [ADR-049](#adr-049) | 既存ANDW.mdへの文書追加 | 決定 |
| [ADR-051](#adr-051) | 第三者ライセンスの生成と配布ゲート | 実装済み・未公開 |

---

<a id="adr-001"></a>
## ADR-001 名称
- 決定: 名称は **ANDW（アンドゥ）**。
- 理由: 仮称として採用。

<a id="adr-002"></a>
## ADR-002 ドキュメント特化型
- 決定: 汎用IDEやプロジェクト管理ツールには広げず、ドキュメントの閲覧に特化する。
- 理由: 汎用IDE/PMと競合しない。

<a id="adr-003"></a>
## ADR-003 定義ファイルはANDW.md
- 決定: Workspace/Projectの定義ファイル名は `ANDW.md`（[06_ANDW_SPEC.md](06_ANDW_SPEC.md)）。
- 理由: `project.md` との衝突を回避する。

<a id="adr-004"></a>
## ADR-004 Markdown正本＋リアルタイム監視
- 決定: Markdownの実ファイルを正本とし、ファイルの変更を監視して表示に反映する。
- 理由: AIによる書き換えをそのまま反映するため。

<a id="adr-006"></a>
## ADR-006 PDF・静的HTMLは同一ASTを利用
- 決定: 画面表示、PDF、静的HTMLを同一の文書ASTから作る（[07_RENDER_EXPORT.md](07_RENDER_EXPORT.md)）。
- 理由: 出力の整合を保ち、実装コストを抑えるため。

<a id="adr-010"></a>
## ADR-010 Windows/Electron先行
- 決定: 初期はWindows上のElectronを対象にする。
- 理由: 要件と開発環境に適合するため。

<a id="adr-012"></a>
## ADR-012 ANDW.md未登録でもQuick View
- 決定: ANDW.mdが無いフォルダも、Quick Viewとして閲覧できる。
- 理由: 初回導入の障壁を減らす。

<a id="adr-013"></a>
## ADR-013 CSS Custom Properties＋プレーンCSS
- 決定: Tailwind CSSを採用せず、CSS Custom Properties＋プレーンCSSでUIを構成する。
- 理由: Theme API（`--andw-*`）とアプリ内部スタイルを明確に分離し、依存を減らす。

<a id="adr-014"></a>
## ADR-014 独自スキームでの配信とCSS
- 決定: Rendererは`file://`ではなく独自スキーム`andw-app://bundle/`で配信し、CSPをレスポンスヘッダで付与する。
- 理由: `dist/renderer`以外を読ませず、厳格なCSP（script/styleは`'self'`、connectは`'none'`）を確実に適用するため。

<a id="adr-015"></a>
## ADR-015 unified/remarkと自前レンダラ
- 決定: Markdownはunified/remark（GFM）でmdastを作り、自前のReactレンダラで描画する。react-markdownと生HTMLは使わない。
- 理由: 単一AST→Screen/Printの方針、HTMLを一切解釈しない安全性、将来のPrint Rendererでの共用。

<a id="adr-016"></a>
## ADR-016 ANDW.mdのエラー扱い
- 決定: ANDW.mdの構造エラー（version／type／name／id／未知キー／重複id）は、定義全体を無効にしてQuick Viewにする。個別`path`の不正は、該当項目のみ「読み込み拒否」として警告し、他の項目は有効のままにする。
- 理由: 1件のパス誤りで全体が使えなくなるのを避けつつ、外部パスは決して読まないため。

<a id="adr-017"></a>
## ADR-017 独自のデザイントークン
- 決定: 標準テーマはANDW独自の`--andw-*`トークンで定義し、外部のデザインシステムは直接取り込まない（スペーシング・状態表現の考え方のみ参照）。
- 理由: 既存のデザインシステムは業務画面向けで、長文閲覧（本文16px・行間1.9）とダークテーマの要件に合わないため。

<a id="adr-019"></a>
## ADR-019 Mermaidの隔離
- 決定: Mermaid描画は`sandbox="allow-scripts"`（`allow-same-origin`なし）のオパークオリジンiframeに隔離し、`postMessage`で`{id, code, theme}`のみ渡す。SVGは親ウィンドウへ抽出せず、描画後の高さのみ親へ返す。
- 理由: 親アプリのCSPを緩めずに、Mermaidが生成するstyleやDOM操作を隔離するため。クリック実行はMermaidの`securityLevel: 'strict'`で無効化する。

<a id="adr-020"></a>
## ADR-020 画像の扱い
- 決定: 画像はPNG/JPEG/GIF/WEBPのみ対応する。rootバウンドな相対パスのみ許可し、Mainプロセスでbase64の`data:` URLへ変換してIPCで渡す。外部URL画像とSVGは対象外。
- 理由: 外部画像の自動取得を避けつつ表示を実現するため。SVGは`<script>`やイベントハンドラを埋め込める非信頼フォーマットで、専用のサニタイザが未実装のため除外する。

<a id="adr-021"></a>
## ADR-021 Mermaid描画要求のid管理
- 決定: Mermaidの各描画要求に一意なrequest id（iframe世代＋連番）を付け、応答もそのidと厳密に一致するものだけを反映する。タイムアウト時はiframeごと破棄して再マウントし、同一入力の自動リトライはしない。
- 理由: 文書やテーマの高速切替で、古い非同期応答が新しい描画を上書きする競合を防ぐため。`mermaid.render()`は外部からキャンセルできず、無応答のフレームはiframeごと捨てて初めてCPU専有を止められる。

<a id="adr-022"></a>
## ADR-022 Mermaidの入力上限
- 決定: Mermaidサンドボックスに`maxTextSize`と`maxEdges`の保守的な上限を設定する。
- 理由: 文字数だけでは防げない「少ない文字数で巨大な図」を、レイアウト計算に入る前に弾くため。

<a id="adr-023"></a>
## ADR-023 TOCTOUへの追加保証をしない
- 決定: `readImageInsideRoot`／`readMarkdownInsideRoot`は、realpath解決後に別途openする構成のままとし、realpath→open間のTOCTOU（シンボリックリンクの差し替え競合）への追加の原子性保証は行わない。
- 理由: ANDWはローカル単一ユーザー向けのデスクトップアプリで、想定される攻撃者は既に利用者が選んだフォルダへ書き込める状態にあり、同種のリスクは一般のローカルファイル閲覧アプリに共通する。fd経由の再検証はWindowsでは手段がなく、不釣り合いに複雑になる。
- 状態: 脅威モデルとして許容。

<a id="adr-024"></a>
## ADR-024 role／カテゴリ／タグ
- 決定: role（ANDW.md由来・固定）とカテゴリ／タグを区別する。カテゴリ・タグは `<userData>/metadata/<rootKey>.json` に保存し、Markdown・ANDW.mdは書き換えない。既定カテゴリはroleから自動生成し、「未分類」を設ける。並びは、カテゴリはユーザー順、文書はタイトル順または登録順。rootKeyはルートの実パスのハッシュ、docKeyは`project.id`と`doc.id`。
- 制約: フォルダを移動するとrootKeyが変わり、別ルート扱いになる（引継ぎの提案は未実装）。

<a id="adr-027"></a>
## ADR-027 Mermaidのテーマ連動
- 決定: 親が検証済みの`#rrggbb`の8色（`MERMAID_VARS`）を描画要求に添付し、サンドボックスが`theme:base`＋`themeVariables`へ写像する。iframeの`color-scheme`をテーマに合わせ、不透明な白キャンバスを防ぐ。sandbox／CSP／IPCは変更しない。
- 理由: ダークテーマでの白背景と不統一の解消。トークンとの乖離は単体テストで検知する。

<a id="adr-028"></a>
## ADR-028 文書内の裸の相対パス
- 決定: 文書内の裸の相対パス（ディレクトリ区切りが1つ以上で、`.md`／`.markdown`で終わるもの）を、コード・インラインコード・既存リンク・画像を除いて検出する。存在確認はバッチIPC `checkLinks`で行う（文書相対→root相対、realpathでroot境界）。状態は ok／missing／blocked／not-document。欠損・禁止はホバー／フォーカスで理由を表示する。外部リクエストはしない。
- 理由: 保守的な規則で誤検出を抑える。root外の存在有無は漏らさない。

<a id="adr-029"></a>
## ADR-029 戻る/進む
- 決定: 文書・フォルダ一覧・目次アンカーを1エントリとして戻る/進むを扱い、スクロール位置を復元する（上限100）。`Alt+←/→`とマウスの戻る/進むに対応。パンくずは実フォルダ階層で、フォルダ押下はアプリ内の一覧表示とする（OSの外部起動はしない）。

<a id="adr-036"></a>
## ADR-036 ファイル監視
- 決定: 依存を増やさず、Node標準の再帰`fs.watch`（`src/main/root-watcher.ts`、読み取り専用）を採用する。イベントはヒントとして扱い、Markdown／ディレクトリの作成・削除・改名のみを通し、除外フォルダ・`.env*`・シンボリックリンク／ジャンクション経由は無視する。250msのトレーリングデバウンス（最大1s）で1通知に集約する。監視は最新に開いたrootのみ。
- 補足: 監視エラーは再接続（指数バックオフ）後に再走査を通知し、スリープ復帰でも全体を再走査する（[08_FILE_INDEX_HISTORY.md](08_FILE_INDEX_HISTORY.md)）。

<a id="adr-040"></a>
## ADR-040 Git履歴の読取表示
- 決定: 選択文書の既存コミット履歴を、git CLIの**読取専用**呼び出しで表示する（`src/main/git-history.ts`）。①`execFile`（shellなし）・絶対パスの`git`・グローバルオプション固定＋4サブコマンド（`rev-parse --show-toplevel`／`log`／`ls-files`／`diff --quiet`）の許可リストを実行直前に検査。②環境変数はゼロから作成し、システム／ユーザー設定は読まない。③root直下の`.git`が通常のディレクトリで、HEAD／config／objects／refsが実体であり、`objects/info/alternates`・`commondir`・configの`include`／`includeIf`／`core.worktree`／`core.bare`／partial clone／promisor／worktreeConfigが無いことを実行前に確認する。④全体5秒・出力768KiB・50件ずつ（最大500件）・同時1プロセス。⑤履歴の作者・件名は信頼しない入力として制御文字・bidiを除去し長さを制限、画面はReactのテキストとしてのみ描画する。
- 理由: 差分・スナップショット・復元の共通の土台になる、安全な版の取得口を最小の攻撃面で作るため。リポジトリ側の設定による外部プログラム起動（fsmonitor／diff.external／textconv／pager／gpg／credential等）と、root外の読出し（include・alternates・worktree）を、無効化と事前拒否の二重で防ぐ。
- 却下: 純JSのGit実装（新規依存・巨大化）／`git status`（索引を書き換え得る・遅い）／親ディレクトリのリポジトリの利用（root外）／ユーザーのグローバル設定の継承／Gitの設定を自動変更しての回避。
- 結果: 失敗はすべて説明つきの状態（リポジトリでない／Git未インストール／非対応の構成／所有者不一致／タイムアウト／出力過大）で、閲覧・検索・監視・出力には影響しない。残る制約: Git 2.32未満は`GIT_CONFIG_GLOBAL`を無視する。保証範囲は「Git起動前の構成確認」までで、実行中のTOCTOUは残る。

<a id="adr-041"></a>
## ADR-041 Git版間の差分ビュー
- 決定: ①過去の版はGitのオブジェクトDBだけから取得する（`log --follow --name-only`→`ls-tree -z --long`→`cat-file blob <完全なオブジェクト名>`）。作業ツリーを読む呼び出しや、フィルタ／textconvを通す呼び出し（`diff`／`show`／`status`／`cat-file --textconv|--filters`）は存在しない。②各コミットでの文書パスは`--follow`の出力から得て、呼び出し側のパスは受け取らない。③行単位のMyers差分を依存なしで自前実装する。上限（各版2 MiB・20,000行・編集距離2,500・2秒）を超えたら理由を示して中止し、不完全な差分は出さない。
- 理由: 差分の正しさ（最短編集スクリプト、改行コード非依存）と、リポジトリが指定する外部プログラム・root外参照を一切使わないこと。
- 却下: `git diff`／`git show`／`git cat-file --textconv`（フィルタ・textconv・外部diffが起動し得る）／Worker（CSPの緩和が必要）／メインプロセスでの差分計算（メインを塞ぐ）／呼び出し側が送るパスの利用／文書の改行コード差を行差分として数えること。
- 結果: 取得失敗・巨大・非テキスト・改名・削除・履歴書き換えはすべて理由つきの状態になり、閲覧・検索・監視・出力には影響しない。

<a id="adr-043"></a>
## ADR-043 過去版の文書への復元
- 決定: Git版／ローカルスナップショット版を、利用者の**明示確認**のうえ現在のMarkdown文書へ復元する（`src/main/document-restore.ts`）。①**2段階**: `prepare`は両版を読んで計画（版・現在のSHA-256）をメモリに記憶するだけで何も書かない。`apply`は`confirm === true`が無ければ何もせず、あれば計画を同期的に1回だけ取り出す（二重クリックの2回目は`plan-not-found`）。②書込み前に両版を元の取得口から再取得し、生バイトのSHA-256が確認時と一致しなければ中止する。③現行版を`<userData>/restore-backups/…`に一時ファイル→renameで保存し、読み戻して検証する。以降は同一フォルダの一時ファイルからの原子的な更新と、生バイトのSHA-256検証（[08_FILE_INDEX_HISTORY.md](08_FILE_INDEX_HISTORY.md)）。
- 理由: 復元は原本を書き換える操作のため、「失敗し得る手順はすべて原本を触る前に置き、最後のrenameだけが原本に作用する」構成にして、障害・競合・取り違えで利用者の内容を失わないことを最優先にした。
- 却下: 確認なしの自動復元／Gitの`checkout`・`restore`・`reset`・`stash`（Gitを書き換える）／デコード後のテキストでの書込み（BOM・改行・不正バイトが変わる）／原本への直接上書き／別フォルダ・OS一時領域の一時ファイル（異なるボリュームでrenameが原子的でない）／検証失敗時の自動巻き戻し（二重上書きの危険）／退避の暗号化（鍵管理を持たない。「暗号化されない」ことを画面と文書で明示）／退避の無制限保持。

<a id="adr-044"></a>
## ADR-044 標準4テーマ・追加6テーマの保全・フォント同梱・狭い画面のソースペイン
- 決定: ①MVPの標準テーマは4種（Dark=`codex-ice-dark`／Light=`codex-ice-light`／Blueprint=`blueprint-dark`／Paper=`newsprint-light`）。既定はDark。②残り6テーマは削除せず、CSS資産を`src/renderer/themes-reserved/*.reserved.css`へ**無変更で退避**する（アプリから未読込・ビルドに含まれない）。③旧設定に除外テーマのIDがあれば表示はDark／Lightへフォールバックし、元のIDは`settings.json`の`reservedThemes`（許可リスト内のIDのみ・スロット別）に非破壊で保持する。rendererからは書けない。④利用者CSSは将来対象とし、テーマ設定の画面名は「テーマ設定」とする。⑤日本語の表示にはBIZ UDPGothic（サブセット）、コード表示には等幅フォントを、OFLに基づいて同梱する。⑥ソースを開いて文書幅が400px未満になる場合に、右パネル→左サイドバーの順で自動収納し、閉じる／ウィンドウ拡大で復元する（保存設定は変更しない）。
- 理由: ①標準を絞ると視覚・保守の検証範囲が現実的になる。②③将来の拡張テーマで利用者の過去の選択を失わず、本番機能も壊さない。⑤Windows固有フォントを再配布せず、画面とPDFで同じ字形にする。⑥実測（既定のソース幅440pxで、文書幅が1600pxで401px、1440pxで241px、約1100px以下で0）に基づく。
- 却下: ②を即時に別パッケージ化・削除（本番機能への影響が未検証）／Windows付属フォントの抽出再配布（ライセンス不可）／フォントの実行時ダウンロード／自動収納の永続化（利用者の保存設定を勝手に変える）。
- 結果と残存: HTML出力はシステムフォントに依存する（同梱フォントは埋め込まない。PDFには埋め込まれる）。Mermaidの文字はサンドボックス内のシステムフォント。Bahnschrift／Segoe UI等はシステムフォールバックとして指定のみ（再配布なし）。
- 補足（現行の事実）: 当初のコード用フォントは後に**JetBrains Mono NL**（無改変の静的TTF）へ置き換えられました。現行の同梱フォントとライセンスは `THIRD_PARTY_LICENSES.md` を参照してください。

<a id="adr-047"></a>
## ADR-047 ANDW.mdの新規作成（読取専用の唯一の追加例外）
- 決定: ①通常の閲覧は引き続き読取専用。**ユーザーフォルダへの書込み許可を、未存在のANDW.md 1ファイルの新規作成だけ**に限って追加する（既存ANDW.mdの更新・上書き・修復・削除、他のファイルの変更・作成は一切しない）。②**二段階**: `setupPrepare`（読取のみ。ドラフト検証・本文生成・`parseAndwDefinition`での逆検証・登録文書の実在確認・実際の絶対保存先の計算・使い捨てトークン発行）→ 利用者が保存先と全文を見て「ANDW.mdを作成」を押す → `setupCommit`（トークン必須）。③rendererが送るのは**構造化ドラフト**（kind・name・id・documents）とrootId・targetId・画面の状態だけ。保存先のパス・ファイル名・ファイル本文を渡す汎用APIは作らない。本文はMainが生成し、Mainのメモリに保持する。
- 却下: 既存ANDW.mdの上書き・更新・修復（要確認の自動修復を含む）／rendererから保存先やファイル本文を受け取る保存API／確認なしの自動保存／未登録サブフォルダの自動Project化／realpath確認と`wx`だけでTOCTOUが解消したとする記述／一時ファイルを作ってリネームする方式（既存名の上書き保護が弱く、`wx`と排他的ハンドルのほうが単純）／固定できないときに固定なしで書く方式（Windowsでは拒否）／トークンのディスク保存。
- 補足（現在の書込み操作との関係）: 上の決定は、ANDW.mdの新規作成を認めた時点のものです。現在、利用者の明示的な確認を経てユーザーのファイルを書き換える操作は、**ANDW.mdの新規作成**（本ADR）、**既存ANDW.mdへの文書追加**（[ADR-049](#adr-049)）、**過去版からの文書の復元**（[ADR-043](#adr-043)）の3種です。いずれも別々の権限・手順・検証を持ち、通常の閲覧・出力は読取専用です。
- 詳細な保護（トークン・排他的作成・保存先の固定・読み戻し検証）: [10_SECURITY_PRIVACY.md](10_SECURITY_PRIVACY.md)、[06_ANDW_SPEC.md](06_ANDW_SPEC.md) §9。

<a id="adr-049"></a>
## ADR-049 既存ANDW.mdへの文書追加
- 決定: ①文書画面の案内を**実際の状態**で出し分ける（ANDW.mdなし／有効なProjectだが未登録／定義が使えない／Workspace直下・所属不明・所属が複数）。登録できるものは**ボタン**（Tab・Enter・Spaceで操作可）。②ANDW.mdなしのQuick Viewは、既存のセットアップウィザードの新規作成モードを、開いている文書を選択済みで起動する。③有効なProjectが既にあるときは、同じ3画面（①対象の確認 → ②追加する文書 → ③最終確認）の「追加モード」。**未登録で、そのProjectに属する文書だけ**が候補。IDとroleは利用者が確認・変更する。④追加は新規作成（ADR-047）とは**別の権限・別のIPC**とし、`documents`への**挿入のみ**で行う。
- 却下: 既存ANDW.mdの全文再生成・整形（コメント・書式を失う）／rendererからの本文・パスの受理／確認なしの自動登録／Workspace本体への文書の追記／所属が曖昧な文書の推定追加／新規作成のサービスへの「上書き許可」の追加（新規作成の安全契約を弱めるため）。
- 詳細: [06_ANDW_SPEC.md](06_ANDW_SPEC.md) §10、[10_SECURITY_PRIVACY.md](10_SECURITY_PRIVACY.md)。

## ADR-050 Windows 11 x64 向けインストーラー（electron-builder + NSIS、v0.1.1）
- 背景: v0.1.0 はソース配布のみで、利用には Node.js・npm とビルドが必要だった。Windows 11 x64 の利用者が Node.js なしで導入・更新・削除できる配布形式が必要になった。
- 決定: ①electron-builder **26.18.0**（MIT、devDependency・版を固定）で NSIS のウィザード型インストーラーを作る。設定は `electron-builder.yml`。②**per-user・昇格なし**（`oneClick: false`・`perMachine: false`・`allowElevation: false`・`requestedExecutionLevel: asInvoker`）。インストール先は選択可、スタートメニューに登録、デスクトップショートカットは作らない。③アンインストールでユーザーデータ（`%APPDATA%\ANDW`）を消さない（`deleteAppDataOnUninstall: false`。`--delete-app-data` を明示した場合だけ削除される）。④`app.asar` には `package.json` と `dist/` のバンドルだけを入れ、`node_modules` を入れない。ライセンスのファイルは ASAR の外にも置く。⑤fuses で `runAsNode`・`NODE_OPTIONS`・`--inspect` を無効化、`onlyLoadAppFromAsar` を有効化。CSP・sandbox・IPC は変更しない。⑥ビルドは publish しない（`publish: null` と `--publish never`）。自動アップデートなし。⑦コード署名なし。SmartScreen の警告と SHA-256 の確認を利用者に案内する。⑧`appId`＝`io.github.satoruterashima.andw`（NSIS の GUID の元。配布後は変更しない）。⑨設定画面の版の表示を、`package.json` の version のビルド時埋め込みに変更。⑩アイコンはアプリ内ロゴから生成した**暫定**の `build/icon.ico`。
- 第三者の部品: インストーラーに組み込まれる NSIS のプラグインは `StdUtils`・`System`・`WinShell`・`nsDialogs`・`nsExec`・`nsis7z`。`StdUtils`・`nsis7z`（LGPL）は、通知とライセンス本文をインストール先の `licenses\installer\` に置き、ソースのアーカイブをインストーラーと同じ Release に置く。`WinShell` は作者の表記が「Freeware」のプラグインで、electron-builder の標準の構成のまま組み込む（[installer/INSTALLER_LICENSES.md](installer/INSTALLER_LICENSES.md)）。
- 却下: Squirrel.Windows（インストール先を選べず自動更新前提）／MSI・WiX（per-user が複雑で過剰）／ZIPのみ（スタートメニュー登録・アンインストールが無い）／perMachine（UAC が必要）／`node_modules` を含む既定の同梱／CSP や fuses を緩めて試験を通すこと。
- 検証: パッケージ版の試験は、`--inspect` の fuse だけを戻した試験用コピー（`app.asar` は配布物と同一）で行う（`tests/e2e/packaged-smoke.spec.ts`）。配布する `ANDW.exe` そのものは `scripts/verify-packaged-exe.mjs` で検査する。手順は [installer/BUILD_AND_PACKAGE.md](installer/BUILD_AND_PACKAGE.md)。
- 未決: 公式アイコン／コード署名の要否／版の違うインストーラーによる上書き更新の実機確認。

<a id="adr-051"></a>
## ADR-051 第三者ライセンスの生成と配布ゲート（v0.1.2 向け）
- 背景: v0.1.1 のインストーラーには、アプリに組み込んだ npm パッケージのライセンス本文がなかった。lockfile の一覧は、組み込まれるコードの一覧とは一致しない（開発依存や、他のパッケージに取り込まれたコードがある）。
- 決定: ①ビルドが、実際に出力へ入ったモジュールを記録する。②確認済みの台帳（`third-party/`）と突き合わせ、本文・表示・版・SHA-256 のいずれかが合わなければ、パッケージを作らない。③通知を生成して `licenses/npm/` に同梱する。④EPL の部品のソースは、インストーラーに入れず、同じ Release で提供する。⑤取り込みはソースマップで検出し、検出できないものは台帳に手書きで固定する。
- 却下: 汎用のライセンス収集ツール（取り込まれたコードを拾えない）／lockfile の一覧をそのまま使う／ソースのアーカイブをインストーラーに入れる。
- 限界: 表示もソースマップもなく写されたコードは検出できない。検査の通過は、法的な適合の判定ではない。
- 詳細: [installer/THIRD_PARTY_MATERIALS.md](installer/THIRD_PARTY_MATERIALS.md)

<a id="adr-052"></a>
## ADR-052 ビルドツールの補助コードの通知と検査（ADR-051 の追補）
- 背景: esbuild が main の出力に書き込む補助コード（`__commonJS`、`__toESM` など）は、esbuild の metafile の入力に現れず、ADR-051 の記録では通知に入らなかった（v0.1.1 の追補通知で判明）。
- 決定: ①ビルドは、main／preload を作ったツールと実際の版を記録する。②検査は、記録に頼らず**出力ファイル**から補助コードの宣言を取り出し、台帳の `buildHelpers`（ツール・版・出力ごとの宣言名と SHA-256）と比べる。③そのツールの節に、インストールされた版のライセンスファイル全文を必須とし、公開元の SHA-256・blob を固定する。④記録の欠落、版の違い、コードの違い、検査できない出力（圧縮など）は失敗する。
- 比較した方法: metafile（補助コードが現れない）／ソースマップ（配布ビルドでは作らず、補助コードには対応する原本がない）／esbuild の手書きの台帳登録だけ（版やコードが変わっても止まらない）／出力の走査（採用）。
- 限界: esbuild の非圧縮の出力の形に頼る。ツールの記録は自己申告。ハッシュは出所の正しさを証明しない。esbuild 以外のツールに変える場合は、取り出し方の見直しが必要。
- 詳細: [installer/THIRD_PARTY_MATERIALS.md](installer/THIRD_PARTY_MATERIALS.md) §3.1

---

## 未決事項
- Theme API v1の変数名（`--andw-*`／`--andw-doc-*`は暫定）。
- SVG画像の安全な表示（サニタイザ実装後に検討）。
- 公式アイコン・最終配色。
- Windows インストーラーのコード署名の要否。
- テーマCSSに許可するセレクタ／APIの最小集合とセキュリティの実証。
- HTML一体型出力のサイズ上限とアセット埋め込み方針。
- P3のチーム同時編集の同期エンジンと競合解決設計。

未決事項は決定として扱わず、検証の結果とともにADRを更新します。

<a id="adr-053"></a>
## ADR-053 インストーラーから WinShell を除く（v0.1.2、ADR-050 の一部を置き換え）
- 背景: NSIS のプラグイン WinShell は、作者の表記が「Freeware」だけで、第三者としての再配布の許諾を確認できなかった（公開済みの 0.1.1 には含まれる）。electron-builder の標準テンプレートが呼び出すため、設定では外せない。
- 決定: ①同じ処理（ショートカットの `System.AppUserModel.ID` の設定、ピン留めの解除、ジャンプリストの削除）を、NSIS の `System` プラグインと付属ヘッダーで書いた `scripts/nsis/andwShell.nsh` に置き換える。②`beforePack` で、electron-builder 26.18.0 の NSIS テンプレートの複製（呼び出し 10 か所を置換）と、`WinShell.dll` を除いたプラグインのフォルダを `dist/` に作り、そのビルドだけそちらを使う。③テンプレートは SHA-256 と置換の件数を照合し、版や内容が違えばビルドを中止する。置換が効かない場合も、DLL が無いため makensis が失敗する。④`appId`・インストーラーの GUID・データの保存先・名称は変えない。
- 却下: `node_modules` の直接編集やパッチ用の依存の追加／`nsis.script` による独自スクリプトへの置き換え（標準の保護と検査を失う）／呼び出しの無効化だけ（AppUserModelID が設定されない）／WinShell の改変・複製／ZIP 配布への変更。
- 影響: electron-builder を更新するときは、テンプレートの差分を確認して `scripts/nsis/no-winshell.mjs` の版とハッシュを更新し、インストール・更新・削除を試験し直す。内部の値（`nsisTemplatesDir`）の上書きに依存する。

## ADR-054 配布する ffmpeg.dll を非独自コーデック版にする（v0.1.2 RC5）
- 背景: Electron の標準の配布物の `ffmpeg.dll` は H.264・AAC の復号器を含む。ANDW は音声・動画を再生しないため、この2つは製品機能に不要で、特許のリスクだけを持ち込む。
- 決定: Electron が同じ版の Release で公開する `ffmpeg-v<版>-win32-x64.zip`（`ffmpeg_branding="Chromium"`、`proprietary_codecs=false`）の DLL を、`afterPack` で差し替える。取得元・版・ZIP と DLL の SHA-256・置き換え元の SHA-256 は `third-party/ffmpeg.json` に固定する。取得失敗・不一致・対象の欠落・Electron の版違いはビルドを失敗させ、元の DLL へは戻さない。
- 却下: `node_modules` の直接編集／手作業の差し替え／Electron の独自ビルド（大きな環境と費用が必要）／Electron の更新。
- 限界: `ANDW.exe`（Chromium）に静的に含まれる OpenH264 や、Windows の機能を使う H.264・AAC の経路は残る。この決定は、製品全体から対象コーデックを除くものではない。開発時の `electron .` は標準の DLL を使う。
- 影響: Electron を更新するときは `third-party/ffmpeg.json`、対応ソース、`FFMPEG-NOTICE.txt` を見直す。
