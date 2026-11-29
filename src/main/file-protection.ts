/**
 * What protects a file, as far as ANDW can read it WITHOUT changing anything and without a new dependency.
 * Replacing a document by rename gives the new file the folder's defaults, not the old file's rights; the restore therefore compares the two
 * and refuses when it cannot show they are the same. No Electron imports. Read-only: nothing here changes a file's rights.
 *
 *   POSIX    : lstat → mode bits, owner, link count.
 *   Windows  : lstat → link count; the DACL as SDDL, through the OS tool `icacls <name> /save <file>` (fixed absolute path, no shell, arguments as an
 *              array, 10 s limit, output in a private file that is removed again). SDDL is locale-independent and shows inherited / explicit entries.
 * What is NOT preserved by replacing a file (and cannot be detected here): the owner on Windows, alternate data streams (e.g. Zone.Identifier), extended
 * attributes, creation time.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Protection {
  /** Number of names (hard links) the file has. */
  nlink: number;
  /** POSIX permission bits (undefined on Windows). */
  mode?: number;
  uid?: number;
  /** Windows: the DACL in SDDL form. `null` when not applicable. */
  acl: string | null;
}

export type InspectProtection = (file: string) => Promise<Protection>;

const icaclsPath = (): string => path.join(process.env.SystemRoot ?? 'C:\Windows', 'System32', 'icacls.exe');

function run(file: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, timeout: 10_000, windowsHide: true, shell: false }, (error) => (error ? reject(error) : resolve()));
  });
}

export const inspectProtection: InspectProtection = async (file) => {
  const st = await fsp.lstat(file);
  if (process.platform !== 'win32') return { nlink: st.nlink, mode: st.mode & 0o7777, uid: st.uid, acl: null };
  const out = path.join(os.tmpdir(), `andw-acl-${randomBytes(8).toString('hex')}.txt`);
  try {
    await run(icaclsPath(), [path.basename(file), '/save', out], path.dirname(file));
    const lines = (await fsp.readFile(out)).toString('utf16le').split(/\r?\n/).filter((l) => l !== '');
    const sddl = lines.slice(1).join('|'); // line 1 is the file name
    if (!/^D:/.test(sddl)) throw new Error('unexpected icacls output');
    return { nlink: st.nlink, acl: sddl };
  } finally {
    await fsp.rm(out, { force: true }).catch(() => undefined);
  }
};

/** Whether the new file is at least as protected as the old one: identical mode bits (POSIX) / identical DACL (Windows). */
export function sameProtection(original: Protection, replacement: Protection): boolean {
  if (original.mode !== undefined || replacement.mode !== undefined) {
    if (original.mode !== replacement.mode) return false;
  }
  if (original.acl !== null || replacement.acl !== null) {
    if (original.acl !== replacement.acl) return false;
  }
  return true;
}
