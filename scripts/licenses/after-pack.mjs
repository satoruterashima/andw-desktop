// electron-builder hook (electron-builder.yml: afterPack): the license files must have arrived next to ANDW.exe.
import { verifyShipped } from './lib.mjs';

export default async function afterPack(context) {
  const problems = verifyShipped(context.packager.projectDir, context.appOutDir);
  if (problems.length) throw new Error(`installed license files are wrong (${problems.length}):\n  ${problems.join('\n  ')}`);
  console.log('installed license files verified next to the application');
}
