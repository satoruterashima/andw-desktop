// electron-builder hook (electron-builder.yml: afterPack): ffmpeg.dll is replaced by the pinned non-proprietary-codec
// build (before the installer is made), and the license files must have arrived next to ANDW.exe.
import { replaceFfmpeg } from '../ffmpeg/lib.mjs';
import { verifyShipped } from './lib.mjs';

export default async function afterPack(context) {
  const wrong = await replaceFfmpeg(context.packager.projectDir, context.appOutDir);
  if (wrong.length) throw new Error(wrong.join('; '));
  console.log('ffmpeg.dll replaced by the pinned non-proprietary-codec build');
  const problems = verifyShipped(context.packager.projectDir, context.appOutDir);
  if (problems.length) throw new Error(`installed license files are wrong (${problems.length}):\n  ${problems.join('\n  ')}`);
  console.log('installed license files verified next to the application');
}
