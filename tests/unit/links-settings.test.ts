import { describe, expect, it } from 'vitest';
import { classifyImage, classifyLink } from '../../src/shared/links';
import { DEFAULT_SETTINGS, RESERVED_THEME_IDS, THEME_IDS, THEME_LABEL, resolveMotion, resolveTheme, sanitizeSettings } from '../../src/shared/settings';

describe('classifyLink', () => {
  const cur = 'docs/spec.md';
  it('classifies safe targets', () => {
    expect(classifyLink('#intro', cur)).toEqual({ kind: 'anchor', fragment: 'intro' });
    expect(classifyLink('req.md#3-非機能要件', cur)).toEqual({ kind: 'document', path: 'docs/req.md', fragment: '3-非機能要件' });
    expect(classifyLink('../README.md', cur)).toEqual({ kind: 'document', path: 'README.md', fragment: null });
    expect(classifyLink('https://example.com/a?b=1', cur)).toEqual({ kind: 'external', url: 'https://example.com/a?b=1' });
  });
  it.each([
    ['javascript:alert(1)', 'scheme'],
    ['JaVaScRiPt:alert(1)', 'scheme'],
    ['file:///C:/Windows/win.ini', 'scheme'],
    ['data:text/html,<script>', 'scheme'],
    ['vbscript:x', 'scheme'],
    ['mailto:a@example.com', 'scheme'],
    ['C:/x.md', 'scheme'],
    ['/etc/passwd', 'outside-root'],
    ['//evil.example/x', 'outside-root'],
    ['../../outside.md', 'outside-root'],
    ['image.png', 'not-markdown'],
    ['', 'invalid'],
  ])('blocks %s', (href, reason) => {
    expect(classifyLink(href, cur)).toEqual({ kind: 'blocked', reason });
  });
});

describe('classifyImage', () => {
  const cur = 'docs/spec.md';
  it('classifies a supported local image', () => {
    expect(classifyImage('assets/diagram.png', cur)).toEqual({ kind: 'local', path: 'docs/assets/diagram.png' });
    expect(classifyImage('../shared.webp', cur)).toEqual({ kind: 'local', path: 'shared.webp' });
  });
  it.each([
    ['https://example.com/a.png', 'external'],
    ['http://example.com/a.png', 'external'],
    ['javascript:alert(1)', 'scheme'],
    ['data:image/png;base64,AAAA', 'scheme'],
    ['/etc/passwd.png', 'outside-root'],
    ['//evil.example/a.png', 'outside-root'],
    ['../../outside.png', 'outside-root'],
    ['diagram.svg', 'not-supported'],
    ['readme.md', 'not-supported'],
    ['', 'invalid'],
  ])('blocks %s', (src, reason) => {
    expect(classifyImage(src, cur)).toEqual({ kind: 'blocked', reason });
  });
});

describe('settings: standard themes and the 10-theme era migration', () => {
  it('offers exactly the four standard themes, with their display names', () => {
    expect([...THEME_IDS]).toEqual(['codex-ice-dark', 'codex-ice-light', 'blueprint-dark', 'newsprint-light']);
    expect(THEME_LABEL).toEqual({ 'codex-ice-dark': 'Dark', 'codex-ice-light': 'Light', 'blueprint-dark': 'Blueprint', 'newsprint-light': 'Paper' });
    expect([...RESERVED_THEME_IDS].sort()).toEqual(['codex-ember-dark', 'codex-ember-light', 'codex-lichen-dark', 'developer-dark', 'editorial-light', 'sumi-light']);
    expect(THEME_IDS.some((t) => (RESERVED_THEME_IDS as readonly string[]).includes(t))).toBe(false);
  });
  it('every reserved id stored as the fixed theme falls back to Dark and is kept, untouched', () => {
    for (const id of RESERVED_THEME_IDS) {
      const out = sanitizeSettings({ appearance: { mode: 'fixed', fixed: id, systemLight: 'codex-ice-light', systemDark: 'codex-ice-dark' } });
      expect(out.appearance.fixed).toBe('codex-ice-dark');
      expect(out.reservedThemes).toEqual({ fixed: id });
    }
  });
  it('reserved ids in the OS-following slots keep their own scheme; a wrong-scheme or unknown id is neither shown nor kept', () => {
    const out = sanitizeSettings({ appearance: { mode: 'system', fixed: 'newsprint-light', systemLight: 'sumi-light', systemDark: 'codex-lichen-dark' } });
    expect(out.appearance).toEqual({ mode: 'system', fixed: 'newsprint-light', systemLight: 'codex-ice-light', systemDark: 'codex-ice-dark' });
    expect(out.reservedThemes).toEqual({ systemLight: 'sumi-light', systemDark: 'codex-lichen-dark' });
    const bad = sanitizeSettings({ appearance: { mode: 'system', systemLight: 'developer-dark', systemDark: 'editorial-light' } });
    expect(bad.reservedThemes).toBeUndefined();
    expect(sanitizeSettings({ appearance: { fixed: '__proto__' } }).reservedThemes).toBeUndefined();
    expect(sanitizeSettings({ appearance: { fixed: { toString: 1 } } }).appearance.fixed).toBe('codex-ice-dark');
  });
  it('the preserved ids survive a round trip (save, load, change another setting) and are never applied', () => {
    const first = sanitizeSettings({ appearance: { mode: 'fixed', fixed: 'sumi-light' }, motion: { mode: 'off' } });
    const reloaded = sanitizeSettings(JSON.parse(JSON.stringify(first)));
    expect(reloaded).toEqual(first);
    const edited = sanitizeSettings({ ...reloaded, layout: { ...reloaded.layout, sourcePane: true } }, reloaded);
    expect(edited.reservedThemes).toEqual({ fixed: 'sumi-light' });
    expect(edited.appearance.fixed).toBe('codex-ice-dark');
    // picking a standard theme does not erase what was kept
    const picked = sanitizeSettings({ ...edited, appearance: { ...edited.appearance, fixed: 'newsprint-light' } }, edited);
    expect(picked.appearance.fixed).toBe('newsprint-light');
    expect(picked.reservedThemes).toEqual({ fixed: 'sumi-light' });
  });
  it('abnormal values: garbage / wrong types / forged reservedThemes never reach the applied theme', () => {
    for (const v of [null, 7, [], 'x', { appearance: null }, { appearance: [] }, { appearance: { fixed: 5, systemLight: [], systemDark: {} } }, { reservedThemes: { fixed: 'evil', systemLight: 'developer-dark' } }]) {
      const out = sanitizeSettings(v);
      expect(THEME_IDS).toContain(out.appearance.fixed);
      expect(THEME_IDS).toContain(out.appearance.systemLight);
      expect(THEME_IDS).toContain(out.appearance.systemDark);
      for (const val of Object.values(out.reservedThemes ?? {})) expect(RESERVED_THEME_IDS).toContain(val);
    }
    expect(sanitizeSettings({ reservedThemes: { fixed: 'evil' } }).reservedThemes).toBeUndefined();
    expect(sanitizeSettings({ reservedThemes: { systemLight: 'developer-dark' } }).reservedThemes).toBeUndefined(); // wrong scheme for that slot
  });
});

describe('settings', () => {
  it('sanitizes untrusted input', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ theme: 'hacker', motion: { mode: 'off', intensity: 'extreme' }, layout: { outlinePanel: 'yes', sourceWidth: 99999 } })).toEqual({
      appearance: DEFAULT_SETTINGS.appearance,
      motion: { mode: 'off', intensity: 'normal', deckPreview: false },
      layout: { outlinePanel: true, sourcePane: false, sourceWidth: 960 },
    });
  });
  it('migrates the earlier theme field', () => {
    // The two old ids are no longer standard themes: shown as Light / Dark, original ids kept under reservedThemes (ADR-044).
    const sys = sanitizeSettings({ theme: 'system' });
    expect(sys.appearance).toMatchObject({ mode: 'system', systemLight: 'codex-ice-light', systemDark: 'codex-ice-dark' });
    expect(sys.reservedThemes).toEqual({ systemLight: 'editorial-light', systemDark: 'developer-dark' });
    const ed = sanitizeSettings({ theme: 'editorial-light' });
    expect(ed.appearance).toMatchObject({ mode: 'fixed', fixed: 'codex-ice-dark' });
    expect(ed.reservedThemes).toEqual({ fixed: 'editorial-light' });
    expect(sanitizeSettings({ theme: 'blueprint-dark' }).appearance).toMatchObject({ mode: 'fixed', fixed: 'blueprint-dark' });
  });
  it('defaults to a fixed Codex Ice Dark, and keeps light/dark slots in their own scheme', () => {
    expect(DEFAULT_SETTINGS.appearance).toMatchObject({ mode: 'fixed', fixed: 'codex-ice-dark' });
    const ap = sanitizeSettings({ appearance: { mode: 'system', systemLight: 'blueprint-dark', systemDark: 'newsprint-light' } }).appearance;
    expect(ap.systemLight).toBe('codex-ice-light');
    expect(ap.systemDark).toBe('codex-ice-dark');
  });
  it('resolves OS-following vs fixed appearance and motion', () => {
    const sys = { ...DEFAULT_SETTINGS.appearance, mode: 'system' as const };
    expect(resolveTheme(sys, true)).toBe('codex-ice-dark');
    expect(resolveTheme(sys, false)).toBe('codex-ice-light');
    expect(resolveTheme({ ...sys, mode: 'fixed', fixed: 'newsprint-light' }, true)).toBe('newsprint-light');
    expect(resolveMotion('system', true)).toBe('off');
    expect(resolveMotion('system', false)).toBe('on');
    expect(resolveMotion('on', true)).toBe('on');
    expect(resolveMotion('off', false)).toBe('off');
  });
});
