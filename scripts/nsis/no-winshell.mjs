// Builds the NSIS installer without the third-party WinShell plug-in (no redistribution permission could be
// confirmed for it; see docs/installer/INSTALLER_LICENSES.md).
//
// electron-builder's templates call WinShell for the shortcut's AppUserModelID, pinned items and the Jump List.
// Instead of editing node_modules or replacing the installer script, this makes two generated directories under
// dist/ and points electron-builder at them for this build only:
//   1. a copy of the builder's own NSIS templates with exactly the WinShell calls replaced by andwShell.nsh
//   2. a copy of the builder's NSIS plug-in directory without WinShell.dll, so that any call that was missed
//      (or a builder that ignores the template override) fails the compile instead of bundling the DLL
// Fails closed: an unexpected builder version or template content stops the build.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const BUILDER_VERSION = '26.18.0';

/** SHA-256 of the unmodified templates of BUILDER_VERSION, and the number of WinShell calls in each. */
export const TEMPLATES = {
  'installer.nsi': { sha256: '8811964416d122612c3e7601728af5d3f998d677918df829a4e8b4c739c8b9f8', calls: 0 },
  'include/installer.nsh': { sha256: '0e319437dd01dcbf911f3f48f664fde0cefbaef704f1cdb1739f63d563f5d4a0', calls: 7 },
  'uninstaller.nsh': { sha256: '9ee2dac4593478083e8aa6f8487287ce9401006ccd50ecc538871d133ea4a42c', calls: 3 },
};

const REPLACEMENTS = [
  [/WinShell::SetLnkAUMI ("[^"\r\n]*") ("[^"\r\n]*")/g, '!insertmacro AndwSetShortcutAppId $1 $2'],
  [/WinShell::UninstShortcut ("[^"\r\n]*")/g, '!insertmacro AndwUnpinShortcut $1'],
  [/WinShell::UninstAppUserModelId ("[^"\r\n]*")/g, '!insertmacro AndwRemoveJumpList $1'],
];

/** Returns the patched text of one template, or throws. */
export function patchTemplate(name, content) {
  const spec = TEMPLATES[name];
  const hash = createHash('sha256').update(content).digest('hex');
  if (hash !== spec.sha256) throw new Error(`no-winshell: ${name} is not the expected ${BUILDER_VERSION} template (${hash})`);
  let text = content.toString('utf8');
  let calls = 0;
  for (const [pattern, replacement] of REPLACEMENTS) {
    text = text.replace(pattern, (match, ...groups) => {
      calls += 1;
      return replacement.replace(/\$(\d)/g, (_, i) => groups[Number(i) - 1]);
    });
  }
  if (calls !== spec.calls) throw new Error(`no-winshell: ${name}: replaced ${calls} WinShell calls, expected ${spec.calls}`);
  if (/WinShell::/i.test(text)) throw new Error(`no-winshell: ${name} still calls WinShell`);
  if (name === 'installer.nsi') {
    const anchor = '!include "common.nsh"';
    if (text.split(anchor).length !== 2) throw new Error('no-winshell: cannot place the include in installer.nsi');
    text = text.replace(anchor, () => `${anchor}\n!include "andwShell.nsh"`);
  }
  return text;
}

export async function applyNoWinShell(projectDir, config) {
  const require = createRequire(path.join(projectDir, 'package.json'));
  const builder = require('app-builder-lib/package.json');
  if (builder.version !== BUILDER_VERSION) {
    throw new Error(`no-winshell: written for app-builder-lib ${BUILDER_VERSION}, found ${builder.version}. Re-check the templates.`);
  }
  const builderRoot = path.dirname(require.resolve('app-builder-lib/package.json'));
  const nsisUtil = require(path.join(builderRoot, 'out/targets/nsis/nsisUtil.js'));
  const { getNsisPluginsPath } = require(path.join(builderRoot, 'out/toolsets/windows.js'));

  const pristine = path.join(builderRoot, 'templates', 'nsis');
  const templates = path.join(projectDir, 'dist', 'nsis-templates');
  rmSync(templates, { recursive: true, force: true });
  cpSync(pristine, templates, { recursive: true });
  for (const name of Object.keys(TEMPLATES)) {
    writeFileSync(path.join(templates, name), patchTemplate(name, readFileSync(path.join(pristine, name))));
  }
  cpSync(path.join(projectDir, 'scripts', 'nsis', 'andwShell.nsh'), path.join(templates, 'andwShell.nsh'));

  // The builder's own, checksum-verified download.
  const plugins = await getNsisPluginsPath(config.toolsets?.nsis, config.nsis?.customNsisResources);
  const resources = path.join(projectDir, 'dist', 'nsis-resources');
  rmSync(resources, { recursive: true, force: true });
  cpSync(plugins, path.join(resources, 'plugins'), {
    recursive: true,
    filter: (source) => path.basename(source).toLowerCase() !== 'winshell.dll',
  });
  const left = readdirSync(path.join(resources, 'plugins'), { recursive: true }).filter((f) => /winshell/i.test(String(f)));
  if (left.length) throw new Error(`no-winshell: WinShell is still in the plug-in copy: ${left.join(', ')}`);
  if (!existsSync(path.join(resources, 'plugins', 'x86-unicode', 'StdUtils.dll'))) {
    throw new Error('no-winshell: the plug-in copy is incomplete');
  }

  process.env.ELECTRON_BUILDER_NSIS_RESOURCES_DIR = resources;
  nsisUtil.nsisTemplatesDir = templates;
  console.log('NSIS: building without WinShell (generated templates and plug-in directory under dist/)');
}
