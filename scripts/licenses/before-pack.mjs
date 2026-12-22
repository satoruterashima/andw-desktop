// electron-builder hook (electron-builder.yml: beforePack). Runs however electron-builder is started: no package is
// made unless the license gate passes. The NSIS installer additionally needs the source archives that are offered
// next to it (npm run dist:win:sources).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pinnedDll } from '../ffmpeg/lib.mjs';
import { applyNoWinShell } from '../nsis/no-winshell.mjs';
import { OUTPUT_DIR, verify } from './lib.mjs';

export default async function beforePack(context) {
  const root = context.packager.projectDir;
  const requireArchives = context.targets.some((t) => t.name !== 'dir');
  const out = path.join(root, OUTPUT_DIR);
  rmSync(out, { recursive: true, force: true });
  const { problems, outputs } = verify(root, { requireArchives });
  if (problems.length) throw new Error(`third-party license check failed (${problems.length}):\n  ${problems.join('\n  ')}`);
  mkdirSync(out, { recursive: true });
  for (const [name, content] of outputs) writeFileSync(path.join(out, name), content);
  await pinnedDll(root); // fail before anything is packaged when the pinned ffmpeg cannot be obtained
  if (requireArchives) await applyNoWinShell(root, context.packager.config);
  console.log(`third-party license check passed before packaging (source archives required: ${requireArchives ? 'yes' : 'no'})`);
}
