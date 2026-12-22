import { useEffect, useRef, useState } from 'react';
import { closeDialogFx, openDialogFx } from '../fx/rich';
import { X, Monitor, Moon, Sun, Zap, ZapOff, Settings2, Check } from 'lucide-react';
import type { Appearance } from '../hooks/useAppearance';
import { THEME_LABEL, THEME_SCHEME, type MotionIntensity, type MotionMode, type ThemeId } from '../../shared/settings';
import { EnableForm, ManageForm, useSnapshotStatus } from './SnapshotControls';
import { LicenseInfo } from './LicenseInfo';

const THEMES: { id: ThemeId; label: string; desc: string; icon: typeof Sun }[] = [
  { id: 'codex-ice-dark', label: THEME_LABEL['codex-ice-dark'], desc: '鋼青のアクセント。コードと図を見やすく', icon: Moon },
  { id: 'codex-ice-light', label: THEME_LABEL['codex-ice-light'], desc: '明るい無彩色の下地。日中の閲覧に', icon: Sun },
  { id: 'blueprint-dark', label: THEME_LABEL['blueprint-dark'], desc: '青焼きの方眼と黄色の印。設計資料に', icon: Moon },
  { id: 'newsprint-light', label: THEME_LABEL['newsprint-light'], desc: '白黒と赤1色。太い罫と極太ゴシック', icon: Sun },
];
const DARK_THEMES = THEMES.filter((t) => THEME_SCHEME[t.id] === 'dark');
const LIGHT_THEMES = THEMES.filter((t) => THEME_SCHEME[t.id] === 'light');

const MOTION_MODES: { id: MotionMode; label: string; icon: typeof Zap }[] = [
  { id: 'system', label: 'OSに従う', icon: Monitor },
  { id: 'on', label: 'オン', icon: Zap },
  { id: 'off', label: 'オフ', icon: ZapOff },
];

const INTENSITIES: { id: MotionIntensity; label: string; desc: string }[] = [
  { id: 'subtle', label: '控えめ', desc: '最小限の反応' },
  { id: 'normal', label: '標準', desc: '推奨（段階的な入場）' },
  { id: 'rich', label: '豊か', desc: 'ゲームUI風（光・波紋・マスク）' },
];

/** V-07 Settings / Motion (P0 subset: theme + motion). Uses native <dialog> for focus trapping. */
/** Local history (snapshots) of the opened folder: what it is, how much it holds, turning it on / off, deleting it. */
function SnapshotSettings({ rootId, docPath, open }: { rootId: string | null; docPath: string | null; open: boolean }) {
  const { status, failed, reload } = useSnapshotStatus(rootId, open);
  const [showEnable, setShowEnable] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!rootId) return <p className="field-hint">フォルダを開くと、そのフォルダのローカル履歴を設定できます。</p>;
  if (failed) return <p className="field-hint" role="status">ローカル履歴の状態を取得できませんでした。</p>;
  if (!status) return <p className="field-hint" role="status">読み込んでいます…</p>;
  if (!status.enabled && (status.usage.events === 0 || showEnable)) return <EnableForm rootId={rootId} docPath={docPath} status={status} onChanged={(message) => { setShowEnable(false); setNote(message ?? null); reload(); }} />;
  return (
    <>
      {note && <p className="field-hint" role="status">{note}</p>}
      <ManageForm rootId={rootId} status={status} onChanged={reload} />
      {!status.enabled && <button type="button" className="btn" onClick={() => setShowEnable(true)}>有効にする…</button>}
    </>
  );
}

export function SettingsDialog({ open, onClose, appearance, rootId = null, docPath = null }: { open: boolean; onClose(): void; appearance: Appearance; rootId?: string | null; docPath?: string | null }) {
  const ref = useRef<HTMLDialogElement>(null);
  const wantOpen = useRef(open);
  const { settings, update, motion, systemReducedMotion } = appearance;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    wantOpen.current = open;
    if (open) {
      if (!dialog.open) dialog.showModal();
      openDialogFx(dialog); // Rich only: grows out of the pressed control
    } else if (dialog.open) {
      closeDialogFx(dialog, () => !wantOpen.current); // Rich only: returns to the origin first
    }
  }, [open]);

  const motionStatus =
    settings.motion.mode === 'system'
      ? systemReducedMotion
        ? 'Windowsの「アニメーション効果」がオフのため、動きを止めています。'
        : 'Windowsの設定に従い、動きを有効にしています。'
      : motion === 'on'
        ? '操作への短い反応と画面遷移を表示します。'
        : 'すべての装飾的な動きを止め、状態の変化は即時に表示します。';

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="settings-title"
      // The native `close` event is async: ignore a stale one that arrives after a quick reopen.
      onClose={() => { if (!ref.current?.open) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="dialog-panel">
        <header className="dialog-head">
          <h2 id="settings-title"><Settings2 aria-hidden="true" />表示設定</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="閉じる">
            <X aria-hidden="true" />
          </button>
        </header>

        <div className="dialog-body">
          <fieldset className="field">
            <legend>外観の決め方</legend>
            <div className="choice-row" role="radiogroup" aria-label="外観の決め方">
              <label className={`choice${settings.appearance.mode === 'fixed' ? ' is-checked' : ''}`}>
                <input type="radio" name="appearance-mode" value="fixed" checked={settings.appearance.mode === 'fixed'} onChange={() => void update({ appearance: { mode: 'fixed' } })} />
                <Settings2 aria-hidden="true" />テーマを固定
              </label>
              <label className={`choice${settings.appearance.mode === 'system' ? ' is-checked' : ''}`}>
                <input type="radio" name="appearance-mode" value="system" checked={settings.appearance.mode === 'system'} onChange={() => void update({ appearance: { mode: 'system' } })} />
                <Monitor aria-hidden="true" />OSの明暗に合わせる
              </label>
            </div>
            <p className="field-status" role="status">
              <span className="dot dot-on" aria-hidden="true" />
              {settings.appearance.mode === 'system'
                ? `「OSに従う」はテーマではなく選択モードです。現在のWindowsは${appearance.systemDark ? 'ダーク' : 'ライト'}のため、${THEMES.find((t) => t.id === appearance.theme)?.label}を使用中です。`
                : `固定テーマ：${THEMES.find((t) => t.id === appearance.theme)?.label}。OSの明暗が変わっても変わりません。`}
            </p>
          </fieldset>

          {settings.appearance.mode === 'fixed' ? (
            <ThemeGroup legend="テーマ" name="theme-fixed" options={THEMES} value={settings.appearance.fixed} onPick={(id) => void update({ appearance: { fixed: id } })} />
          ) : (
            <>
              <ThemeGroup legend="ライトのとき使うテーマ" name="theme-light" options={LIGHT_THEMES} value={settings.appearance.systemLight} onPick={(id) => void update({ appearance: { systemLight: id } })} />
              <ThemeGroup legend="ダークのとき使うテーマ" name="theme-dark" options={DARK_THEMES} value={settings.appearance.systemDark} onPick={(id) => void update({ appearance: { systemDark: id } })} />
            </>
          )}

          <fieldset className="field">
            <legend>アニメーション</legend>
            <div className="choice-row" role="radiogroup" aria-label="アニメーション">
              {MOTION_MODES.map((m) => {
                const Icon = m.icon;
                const checked = settings.motion.mode === m.id;
                return (
                  <label key={m.id} className={`choice${checked ? ' is-checked' : ''}`}>
                    <input type="radio" name="motion-mode" value={m.id} checked={checked} onChange={() => void update({ motion: { ...settings.motion, mode: m.id } })} />
                    <Icon aria-hidden="true" />
                    {m.label}
                  </label>
                );
              })}
            </div>
            <p className="field-status" role="status">
              <span className={`dot ${motion === 'on' ? 'dot-on' : 'dot-off'}`} aria-hidden="true" />
              現在：{motion === 'on' ? 'オン' : 'オフ'}。{motionStatus}
            </p>
          </fieldset>

          <fieldset className="field" disabled={motion === 'off'}>
            <legend>演出の強さ</legend>
            <div className="choice-row" role="radiogroup" aria-label="演出の強さ">
              {INTENSITIES.map((it) => {
                const checked = settings.motion.intensity === it.id;
                return (
                  <label key={it.id} className={`choice choice-stack${checked ? ' is-checked' : ''}`}>
                    <input type="radio" name="motion-intensity" value={it.id} checked={checked} onChange={() => void update({ motion: { ...settings.motion, intensity: it.id } })} />
                    <span>{it.label}</span>
                    <small>{it.desc}</small>
                  </label>
                );
              })}
            </div>
            {motion === 'off' && <p className="field-hint">アニメーションがオフのため、この設定は使われません。</p>}
          </fieldset>

          <fieldset className="field">
            <legend className="field-label">ローカル履歴（スナップショット）</legend>
            <SnapshotSettings rootId={rootId} docPath={docPath} open={open} />
          </fieldset>

          <LicenseInfo />
        </div>

        <footer className="dialog-foot">
          <span className="dialog-foot-note">ANDW {window.andw.info.version} ・ 設定はこのPCのANDW専用フォルダに保存されます</span>
          <button type="button" className="btn btn-primary" onClick={onClose}>完了</button>
        </footer>
      </div>
    </dialog>
  );
}

function ThemeOption({ t, name, checked, onPick }: { t: (typeof THEMES)[number]; name: string; checked: boolean; onPick(id: ThemeId): void }) {
  const Icon = t.icon;
  return (
    <label className={`theme-option${checked ? ' is-checked' : ''}`}>
      <input type="radio" name={name} value={t.id} checked={checked} onChange={() => onPick(t.id)} />
      <span className={`theme-preview preview-${t.id}`} aria-hidden="true">
        <span className="pv-side" />
        <span className="pv-page"><span /><span /><span /></span>
      </span>
      <span className="theme-option-text">
        <span className="theme-option-label"><Icon aria-hidden="true" />{t.label}</span>
        <span className="theme-option-desc">{t.desc}</span>
      </span>
      {checked && <Check aria-hidden="true" className="theme-option-check" />}
    </label>
  );
}

function ThemeGroup({ legend, name, options, value, onPick }: { legend: string; name: string; options: typeof THEMES; value: ThemeId; onPick(id: ThemeId): void }) {
  return (
    <fieldset className="field">
      <legend>{legend}</legend>
      <div className="theme-options">
        {options.map((t) => <ThemeOption key={t.id} t={t} name={name} checked={value === t.id} onPick={onPick} />)}
      </div>
    </fieldset>
  );
}
