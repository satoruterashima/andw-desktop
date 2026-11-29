/** App preferences (stored in ANDW's own userData, never next to user documents). */

/**
 * Standard themes shipped with the MVP (ADR-044).
 * Display names: Dark / Light / Blueprint / Paper. "Follow the OS" is NOT a theme: it is `appearance.mode === 'system'`.
 */
export const THEME_IDS = ['codex-ice-dark', 'codex-ice-light', 'blueprint-dark', 'newsprint-light'] as const;
export type ThemeId = (typeof THEME_IDS)[number];
/** Kept as an alias: the resolved theme is always a concrete theme id. */
export type ResolvedTheme = ThemeId;

/**
 * Themes that are NOT part of the MVP but are kept for a future optional download (ADR-044). They can never be selected or
 * resolved in the MVP; a stored value is kept only in `AppSettings.reservedThemes` so nothing the user once chose is lost.
 */
export const RESERVED_THEME_IDS = [
  'developer-dark', 'editorial-light', 'codex-ember-dark', 'codex-ember-light', 'codex-lichen-dark', 'sumi-light',
] as const;
export type ReservedThemeId = (typeof RESERVED_THEME_IDS)[number];

export const THEME_SCHEME: Record<ThemeId, 'dark' | 'light'> = {
  'codex-ice-dark': 'dark',
  'codex-ice-light': 'light',
  'blueprint-dark': 'dark',
  'newsprint-light': 'light',
};

/** Short names shown in Settings. */
export const THEME_LABEL: Record<ThemeId, string> = {
  'codex-ice-dark': 'Dark',
  'codex-ice-light': 'Light',
  'blueprint-dark': 'Blueprint',
  'newsprint-light': 'Paper',
};

export const APPEARANCE_MODES = ['system', 'fixed'] as const;
export type AppearanceMode = (typeof APPEARANCE_MODES)[number];

export const MOTION_MODES = ['system', 'on', 'off'] as const;
export type MotionMode = (typeof MOTION_MODES)[number];

export const MOTION_INTENSITIES = ['subtle', 'normal', 'rich'] as const;
export type MotionIntensity = (typeof MOTION_INTENSITIES)[number];

export interface AppearanceSettings {
  /** `fixed` uses `fixed`; `system` picks `systemLight` / `systemDark` to match the OS. */
  mode: AppearanceMode;
  fixed: ThemeId;
  systemLight: ThemeId;
  systemDark: ThemeId;
}

/** Original (non-MVP) theme ids found in a stored file; never applied, only kept (non-destructively) for a future optional theme pack. */
export interface ReservedThemes {
  fixed?: ReservedThemeId;
  systemLight?: ReservedThemeId;
  systemDark?: ReservedThemeId;
}

export interface AppSettings {
  appearance: AppearanceSettings;
  /** Present only when an old file named a theme that is no longer a standard one. Display falls back to the defaults. */
  reservedThemes?: ReservedThemes;
  /** `deckPreview` (default false): Scene B only — swaps the Rich document-switch hero for the
   *  Layered Document Deck treatment. Has no effect unless intensity is already "rich"; Standard, Subtle,
   *  Off and OS Reduced Motion are unaffected regardless of this flag. Not yet exposed in Settings UI (trial integration). */
  motion: { mode: MotionMode; intensity: MotionIntensity; deckPreview: boolean };
  layout: { outlinePanel: boolean; sourcePane: boolean; sourceWidth: number };
}

/** Partial update accepted by IPC (nested objects may be partial). */
export interface SettingsPatch {
  appearance?: Partial<AppearanceSettings>;
  motion?: Partial<AppSettings['motion']>;
  layout?: Partial<AppSettings['layout']>;
}

export const SOURCE_WIDTH_MIN = 260;
export const SOURCE_WIDTH_MAX = 960;

/** Default is Codex Ice Dark, fixed (not OS-following). */
export const DEFAULT_SETTINGS: AppSettings = {
  appearance: { mode: 'fixed', fixed: 'codex-ice-dark', systemLight: 'codex-ice-light', systemDark: 'codex-ice-dark' },
  motion: { mode: 'system', intensity: 'normal', deckPreview: false },
  layout: { outlinePanel: true, sourcePane: false, sourceWidth: 440 },
};

const pick = <T extends string>(allowed: readonly T[], value: unknown, fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;

const pickScheme = (value: unknown, scheme: 'dark' | 'light', fallback: ThemeId): ThemeId => {
  const id = pick(THEME_IDS, value, fallback);
  return THEME_SCHEME[id] === scheme ? id : fallback;
};

const asObject = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

const isReserved = (value: unknown): value is ReservedThemeId => typeof value === 'string' && (RESERVED_THEME_IDS as readonly string[]).includes(value);
const isReservedForSlot = (value: unknown, scheme?: 'dark' | 'light'): value is ReservedThemeId =>
  isReserved(value) && (scheme === undefined || RESERVED_SCHEME[value] === scheme);
const RESERVED_SCHEME: Record<ReservedThemeId, 'dark' | 'light'> = {
  'developer-dark': 'dark', 'editorial-light': 'light', 'codex-ember-dark': 'dark', 'codex-ember-light': 'light', 'codex-lichen-dark': 'dark', 'sumi-light': 'light',
};

/** Coerces untrusted input (file contents or IPC payload) into valid settings. Understands the earlier `theme` field and the 10-theme era. */
export function sanitizeSettings(input: unknown, base: AppSettings = DEFAULT_SETTINGS): AppSettings {
  const obj = asObject(input);
  const motion = asObject(obj.motion);
  const layout = asObject(obj.layout);
  const appearance = asObject(obj.appearance);
  const storedReserved = asObject(obj.reservedThemes);

  // Reserved ids are carried forward (from the file's own record, else from the previous state) and only ever added to.
  const reserved: ReservedThemes = { ...(base.reservedThemes ?? {}) };
  if (isReserved(storedReserved.fixed)) reserved.fixed = storedReserved.fixed;
  if (isReservedForSlot(storedReserved.systemLight, 'light')) reserved.systemLight = storedReserved.systemLight;
  if (isReservedForSlot(storedReserved.systemDark, 'dark')) reserved.systemDark = storedReserved.systemDark;

  let ap: AppearanceSettings = { ...base.appearance };
  if (obj.appearance !== undefined) {
    if (isReserved(appearance.fixed)) reserved.fixed = appearance.fixed;
    if (isReservedForSlot(appearance.systemLight, 'light')) reserved.systemLight = appearance.systemLight;
    if (isReservedForSlot(appearance.systemDark, 'dark')) reserved.systemDark = appearance.systemDark;
    ap = {
      mode: pick(APPEARANCE_MODES, appearance.mode, base.appearance.mode),
      fixed: pick(THEME_IDS, appearance.fixed, base.appearance.fixed),
      systemLight: pickScheme(appearance.systemLight, 'light', base.appearance.systemLight),
      systemDark: pickScheme(appearance.systemDark, 'dark', base.appearance.systemDark),
    };
  } else if (typeof obj.theme === 'string') {
    // Legacy (early versions): 'system' | 'developer-dark' | 'editorial-light' (or any later id).
    if (obj.theme === 'system') {
      ap = { ...base.appearance, mode: 'system' };
      reserved.systemLight = 'editorial-light';
      reserved.systemDark = 'developer-dark';
    } else if ((THEME_IDS as readonly string[]).includes(obj.theme)) ap = { ...base.appearance, mode: 'fixed', fixed: obj.theme as ThemeId };
    else if (isReserved(obj.theme)) reserved.fixed = obj.theme;
  }

  const width = typeof layout.sourceWidth === 'number' && Number.isFinite(layout.sourceWidth) ? layout.sourceWidth : base.layout.sourceWidth;
  const out: AppSettings = {
    appearance: ap,
    motion: {
      mode: pick(MOTION_MODES, motion.mode, base.motion.mode),
      intensity: pick(MOTION_INTENSITIES, motion.intensity, base.motion.intensity),
      deckPreview: typeof motion.deckPreview === 'boolean' ? motion.deckPreview : base.motion.deckPreview,
    },
    layout: {
      outlinePanel: typeof layout.outlinePanel === 'boolean' ? layout.outlinePanel : base.layout.outlinePanel,
      sourcePane: typeof layout.sourcePane === 'boolean' ? layout.sourcePane : base.layout.sourcePane,
      sourceWidth: Math.round(Math.min(SOURCE_WIDTH_MAX, Math.max(SOURCE_WIDTH_MIN, width))),
    },
  };
  if (Object.keys(reserved).length > 0) out.reservedThemes = reserved;
  return out;
}

export function resolveTheme(appearance: AppearanceSettings, systemPrefersDark: boolean): ThemeId {
  if (appearance.mode === 'system') return systemPrefersDark ? appearance.systemDark : appearance.systemLight;
  return appearance.fixed;
}

/** `system` follows the OS reduced-motion setting: reduce ⇒ off. */
export function resolveMotion(mode: MotionMode, systemPrefersReduced: boolean): 'on' | 'off' {
  if (mode === 'system') return systemPrefersReduced ? 'off' : 'on';
  return mode;
}
