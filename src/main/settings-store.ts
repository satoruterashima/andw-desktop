/** Persists AppSettings to `<userData>/settings.json` with an atomic write. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, THEME_IDS, sanitizeSettings, type AppSettings } from '../shared/settings';

export class SettingsStore {
  private current: AppSettings = DEFAULT_SETTINGS;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  async load(): Promise<AppSettings> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      this.current = sanitizeSettings(JSON.parse(raw));
    } catch {
      // Missing or corrupt settings: fall back to defaults (never crash on startup).
      this.current = DEFAULT_SETTINGS;
    }
    return this.current;
  }

  get(): AppSettings {
    return this.current;
  }

  async update(patch: unknown): Promise<AppSettings> {
    const p = typeof patch === 'object' && patch !== null ? (patch as Record<string, unknown>) : {};
    const { theme: _legacy, reservedThemes: _reserved, ...rest } = p; // a renderer can neither write the legacy field nor the preserved ids
    // IPC may only name the four standard themes. Anything else (a reserved id, an unknown id, a wrong type) is dropped from the patch,
    // so the current theme stays and sanitizeSettings() never sees an id it could copy into reservedThemes: that record is written only
    // when an old settings file is loaded from disk.
    const ap: Record<string, unknown> = typeof p.appearance === 'object' && p.appearance !== null ? { ...(p.appearance as Record<string, unknown>) } : {};
    for (const slot of ['fixed', 'systemLight', 'systemDark']) {
      if (slot in ap && !(typeof ap[slot] === 'string' && (THEME_IDS as readonly string[]).includes(ap[slot] as string))) delete ap[slot];
    }
    const merged = {
      ...this.current,
      ...rest,
      motion: { ...this.current.motion, ...(typeof p.motion === 'object' && p.motion ? p.motion : {}) },
      appearance: { ...this.current.appearance, ...ap },
      layout: { ...this.current.layout, ...(typeof p.layout === 'object' && p.layout ? p.layout : {}) },
    };
    this.current = sanitizeSettings(merged, this.current);
    const snapshot = JSON.stringify(this.current, null, 2);
    this.writing = this.writing.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await fs.writeFile(tmp, snapshot, 'utf8');
      await fs.rename(tmp, this.file);
    }).catch((error: unknown) => {
      console.error('[andw] failed to save settings:', error instanceof Error ? error.message : 'unknown error');
    });
    await this.writing;
    return this.current;
  }
}
