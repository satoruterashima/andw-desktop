/**
 * Loads settings, resolves theme/motion against OS preferences, and applies them
 * as attributes on <html>. JS-driven effects must read `motion` from here.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS, resolveMotion, resolveTheme, type AppSettings, type ResolvedTheme, type SettingsPatch } from '../../shared/settings';

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

export interface Appearance {
  settings: AppSettings;
  loaded: boolean;
  theme: ResolvedTheme;
  motion: 'on' | 'off';
  systemReducedMotion: boolean;
  systemDark: boolean;
  update(patch: SettingsPatch): Promise<void>;
}

export function useAppearance(): Appearance {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const systemReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  useEffect(() => {
    let alive = true;
    window.andw.getSettings().then(
      (s) => {
        if (!alive) return;
        setSettings(s);
        setLoaded(true);
      },
      () => setLoaded(true),
    );
    return () => {
      alive = false;
    };
  }, []);

  const theme = resolveTheme(settings.appearance, systemDark);
  const motion = resolveMotion(settings.motion.mode, systemReducedMotion);

  const appliedTheme = useRef<string | null>(null);
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      root.dataset.theme = theme;
    };
    const previous = appliedTheme.current;
    appliedTheme.current = theme;
    const vt = (document as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
    if (previous !== null && previous !== theme && motion === 'on' && typeof vt === 'function') {
      // Cross-fade old → new instead of a hard cut. Duration follows the motion intensity (see tokens / codex-ui.css).
      vt.call(document, apply);
    } else {
      apply();
    }
    root.dataset.motion = motion;
    root.dataset.motionIntensity = settings.motion.intensity;
    // Scene-B-only flag, default off (see shared/settings.ts). fx/scenes.ts reads it from the
    // DOM, the same pattern as data-motion-intensity, so the fx/ layer stays free of a settings import.
    root.dataset.fxDeckPreview = settings.motion.deckPreview ? 'on' : 'off';
    window.andw.reportAppearance(theme);
  }, [theme, motion, settings.motion.intensity, settings.motion.deckPreview]);

  const update = useCallback(async (patch: SettingsPatch) => {
    // Optimistic: apply immediately, then persist through main (which re-validates).
    setSettings((prev) => ({ ...prev, motion: { ...prev.motion, ...patch.motion }, appearance: { ...prev.appearance, ...patch.appearance }, layout: { ...prev.layout, ...patch.layout } }));
    const saved = await window.andw.updateSettings(patch);
    setSettings(saved);
  }, []);

  return { settings, loaded, theme, motion, systemReducedMotion, systemDark, update };
}
