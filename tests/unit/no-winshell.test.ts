// scripts/nsis/no-winshell.mjs: the WinShell calls of electron-builder's templates are replaced exactly, and the build
// stops on anything unexpected. Reads the installed templates; nothing is written.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILDER_VERSION, TEMPLATES, patchTemplate } from '../../scripts/nsis/no-winshell.mjs';

const ROOT = path.resolve(__dirname, '../..');
const template = (name: string) => readFileSync(path.join(ROOT, 'node_modules/app-builder-lib/templates/nsis', name));
const count = (text: string, part: string) => text.split(part).length - 1;

describe('NSIS templates without WinShell', () => {
  it('is written for the installed builder version', () => {
    expect(JSON.parse(readFileSync(path.join(ROOT, 'node_modules/app-builder-lib/package.json'), 'utf8')).version).toBe(BUILDER_VERSION);
  });

  it('replaces every call with the same arguments', () => {
    const installer = patchTemplate('include/installer.nsh', template('include/installer.nsh'));
    const uninstaller = patchTemplate('uninstaller.nsh', template('uninstaller.nsh'));
    expect(installer + uninstaller).not.toMatch(/WinShell/i);
    expect(count(installer, '!insertmacro AndwSetShortcutAppId ')).toBe(5);
    expect(count(installer, '!insertmacro AndwUnpinShortcut ')).toBe(2);
    expect(installer).toContain('!insertmacro AndwSetShortcutAppId "$newStartMenuLink" "${APP_ID}"');
    expect(uninstaller).toContain('!insertmacro AndwRemoveJumpList "${APP_ID}"');
    expect(uninstaller).toContain('!insertmacro AndwUnpinShortcut "$oldStartMenuLink"');
    expect(patchTemplate('installer.nsi', template('installer.nsi'))).toContain('!include "andwShell.nsh"');
  });

  it('leaves every other line of the templates as it was', () => {
    for (const name of Object.keys(TEMPLATES)) {
      const before = template(name).toString('utf8').split('\n').filter((l) => !/WinShell::/.test(l));
      const after = patchTemplate(name, template(name)).split('\n').filter((l) => !/!insertmacro Andw|!include "andwShell\.nsh"/.test(l));
      expect(after).toEqual(before);
    }
  });

  it('stops on a template that differs from the reviewed one', () => {
    for (const name of Object.keys(TEMPLATES)) {
      expect(() => patchTemplate(name, Buffer.concat([template(name), Buffer.from('\n')]))).toThrow(/not the expected/);
    }
  });

  it('keeps the macros free of the WinShell plug-in', () => {
    const macros = readFileSync(path.join(ROOT, 'scripts/nsis/andwShell.nsh'), 'utf8');
    expect(macros).not.toMatch(/WinShell::/);
  });
});
