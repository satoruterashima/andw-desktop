import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(p, 'utf8');

describe('FFmpeg (LGPL) notice', () => {
  const notice = read('build/FFMPEG-NOTICE.txt');
  const panel = read('src/renderer/components/LicenseInfo.tsx');

  it('states use, license, copyright, source and replacement in the shipped file', () => {
    for (const text of ['FFmpeg project under the LGPLv2.1 or later', 'Copyright (c) the FFmpeg developers', 'licenses\\installer\\LGPL-2.1.txt', 'ffmpeg-source-electron-45.2.3-fc2e3525.tar', 'reverse engineering']) expect(notice).toContain(text);
  });

  it('is shipped next to ANDW.exe', () => {
    expect(read('electron-builder.yml')).toContain('to: FFMPEG-NOTICE.txt');
  });

  it('is shown inside the app with a reference to the license text', () => {
    expect(panel).toContain('FFmpeg project under the LGPLv2.1 or later');
    expect(panel).toContain('LGPL-2.1.txt');
    expect(read('src/renderer/components/SettingsDialog.tsx')).toContain('<LicenseInfo />');
  });

  it('names the Electron version the source package was made for', () => {
    expect(JSON.parse(read('node_modules/electron/package.json')).version).toBe('45.2.3');
  });
});
