import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../../src/main/settings-store';
import { DEFAULT_SETTINGS, THEME_IDS } from '../../src/shared/settings';

const dirs: string[] = [];
const fileIn = () => { const d = mkdtempSync(path.join(tmpdir(), 'andw-settings-')); dirs.push(d); return path.join(d, 'settings.json'); };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe('SettingsStore: themes across restarts', () => {
  it('a 10-theme-era file naming an excluded theme shows Dark, keeps the id on disk after a save, and survives restarts', async () => {
    const file = fileIn();
    writeFileSync(file, JSON.stringify({ appearance: { mode: 'fixed', fixed: 'sumi-light', systemLight: 'editorial-light', systemDark: 'codex-lichen-dark' }, motion: { mode: 'off', intensity: 'rich', deckPreview: false } }), 'utf8');
    const a = new SettingsStore(file);
    const loaded = await a.load();
    expect(loaded.appearance).toEqual({ mode: 'fixed', fixed: 'codex-ice-dark', systemLight: 'codex-ice-light', systemDark: 'codex-ice-dark' });
    expect(loaded.motion.mode).toBe('off');
    await a.update({ layout: { sourcePane: true } });
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    expect(onDisk.reservedThemes).toEqual({ fixed: 'sumi-light', systemLight: 'editorial-light', systemDark: 'codex-lichen-dark' });
    expect(onDisk.appearance.fixed).toBe('codex-ice-dark');
    const b = new SettingsStore(file);
    const again = await b.load();
    expect(again).toEqual(a.get());
  });
  it('switching among the four standard themes persists and restores', async () => {
    const file = fileIn();
    const s = new SettingsStore(file);
    await s.load();
    for (const id of THEME_IDS) {
      await s.update({ appearance: { fixed: id } });
      expect((await new SettingsStore(file).load()).appearance.fixed).toBe(id);
    }
  });
  const LEGACY = { appearance: { mode: 'system', fixed: 'sumi-light', systemLight: 'editorial-light', systemDark: 'codex-lichen-dark' } };
  const KEPT = { fixed: 'sumi-light', systemLight: 'editorial-light', systemDark: 'codex-lichen-dark' };
  const loadLegacy = async () => { const file = fileIn(); writeFileSync(file, JSON.stringify(LEGACY), 'utf8'); const s = new SettingsStore(file); await s.load(); return { s, file }; };

  it('load migrates a 10-theme-era file into reservedThemes, and a legal change afterwards keeps it', async () => {
    const { s } = await loadLegacy();
    expect(s.get().reservedThemes).toEqual(KEPT);
    await s.update({ appearance: { fixed: 'blueprint-dark', systemLight: 'newsprint-light', systemDark: 'codex-ice-dark' }, motion: { mode: 'off' }, layout: { sourcePane: true } });
    expect(s.get().appearance).toMatchObject({ fixed: 'blueprint-dark', systemLight: 'newsprint-light', systemDark: 'codex-ice-dark' });
    expect(s.get().reservedThemes).toEqual(KEPT);
  });
  it('IPC update with a reserved / unknown / malformed theme id in ANY slot is ignored: the theme stays and reservedThemes is untouched', async () => {
    for (const bad of ['developer-dark', 'codex-ember-light', 'sumi-light', 'evil', '', 7, null, {}, ['codex-ice-dark']]) {
      for (const slot of ['fixed', 'systemLight', 'systemDark'] as const) {
        const fresh = new SettingsStore(fileIn());
        await fresh.load();
        const before = JSON.stringify(fresh.get());
        await fresh.update({ appearance: { [slot]: bad } });
        expect(JSON.stringify(fresh.get()), `${slot}=${JSON.stringify(bad)}`).toBe(before);
        expect(fresh.get().reservedThemes).toBeUndefined();
      }
    }
  });
  it('an existing preserved record cannot be overwritten by naming another reserved id', async () => {
    const { s } = await loadLegacy();
    await s.update({ appearance: { fixed: 'developer-dark', systemLight: 'sumi-light', systemDark: 'codex-ember-dark' } });
    expect(s.get().reservedThemes).toEqual(KEPT);
    expect(s.get().appearance).toMatchObject({ fixed: 'codex-ice-dark' });
  });
  it('reservedThemes cannot be written directly (set, replace, delete)', async () => {
    const { s } = await loadLegacy();
    await s.update({ reservedThemes: { fixed: 'developer-dark' } });
    expect(s.get().reservedThemes).toEqual(KEPT);
    await s.update({ reservedThemes: {} });
    expect(s.get().reservedThemes).toEqual(KEPT);
    await s.update({ reservedThemes: null });
    expect(s.get().reservedThemes).toEqual(KEPT);
    const clean = new SettingsStore(fileIn());
    await clean.load();
    await clean.update({ reservedThemes: { fixed: 'sumi-light' } });
    expect(clean.get().reservedThemes).toBeUndefined();
  });
  it('a mixed patch applies its legal part (mode, a standard theme) and ignores the illegal part; a wrong-scheme standard theme is not applied', async () => {
    const { s, file } = await loadLegacy();
    await s.update({ appearance: { mode: 'fixed', fixed: 'newsprint-light', systemLight: 'developer-dark', systemDark: 'newsprint-light' } });
    expect(s.get().appearance).toMatchObject({ mode: 'fixed', fixed: 'newsprint-light', systemLight: 'codex-ice-light', systemDark: 'codex-ice-dark' });
    expect(JSON.parse(readFileSync(file, 'utf8')).reservedThemes).toEqual(KEPT);
  });
  it('standard themes still persist and restore after the guard, and the on-disk preserved record survives a restart', async () => {
    const { s, file } = await loadLegacy();
    for (const id of THEME_IDS) {
      await s.update({ appearance: { fixed: id } });
      const re = await new SettingsStore(file).load();
      expect(re.appearance.fixed).toBe(id);
      expect(re.reservedThemes).toEqual(KEPT);
    }
  });
  it('a corrupt file falls back to the defaults', async () => {
    const file = fileIn();
    writeFileSync(file, '{ not json', 'utf8');
    expect(await new SettingsStore(file).load()).toEqual(DEFAULT_SETTINGS);
  });
});
