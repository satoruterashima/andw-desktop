/**
 * License notices reachable from inside the app (Settings). ffmpeg.dll is an LGPL library, so the notice and the
 * copyright lines are shown here with a reference to the license text; the shipped files carry the same information
 * (FFMPEG-NOTICE.txt, licenses/, LICENSES.chromium.html). Static text only: no IPC, no external loading.
 */
export function LicenseInfo() {
  return (
    <fieldset className="field">
      <legend className="field-label">ライセンス情報 / Licenses</legend>
      <p className="field-hint">
        ANDW は MIT ライセンスです。Copyright (c) 2026 SATO Works
      </p>
      <p className="field-hint">
        このソフトウェアは、FFmpeg プロジェクトのライブラリ（ffmpeg.dll）を LGPL バージョン 2.1 以降の条件で使っています。
        Copyright (c) the FFmpeg developers
      </p>
      <p className="field-hint" lang="en">This software uses libraries from the FFmpeg project under the LGPLv2.1 or later.</p>
      <p className="field-hint">
        ソースコードは、このインストーラーの配布場所（ANDW の Releases ページ）で提供します。ライブラリの改変・差し替えの方法は、
        インストール先の FFMPEG-NOTICE.txt にあります。そのほかの通知は LICENSES.chromium.html と licenses フォルダにあります。
      </p>
      <p className="field-hint">
        LGPL 2.1 の全文：インストール先の licenses\installer\LGPL-2.1.txt
      </p>
    </fieldset>
  );
}
