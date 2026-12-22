// Puts Electron's official non-proprietary-codec ffmpeg.dll into the packaged app (pinned in third-party/ffmpeg.json).
// Every step fails the build on a mismatch; there is no fallback to the DLL that came with Electron.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export function loadPin(root) {
  const pin = JSON.parse(readFileSync(path.join(root, 'third-party', 'ffmpeg.json'), 'utf8'));
  for (const key of ['electron', 'asset', 'url', 'zipSha256', 'dllSha256', 'replacesDllSha256']) if (!pin[key]) throw new Error(`third-party/ffmpeg.json: ${key} is missing`);
  if (!pin.url.startsWith('https://github.com/electron/electron/releases/download/')) throw new Error('third-party/ffmpeg.json: the url must be an official electron/electron release asset');
  return pin;
}

/** One entry of a zip file, read through its central directory. Nothing is written to disk. */
export function zipEntry(zip, name) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a zip file');
  let at = zip.readUInt32LE(eocd + 16);
  for (let i = 0, n = zip.readUInt16LE(eocd + 10); i < n; i++) {
    const [method, size, nameLen, extra, comment, local] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)];
    if (zip.toString('utf8', at + 46, at + 46 + nameLen) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const body = zip.subarray(start, start + size);
      if (method === 0) return body;
      if (method === 8) return inflateRawSync(body);
      throw new Error(`unsupported zip method ${method}`);
    }
    at += 46 + nameLen + extra + comment;
  }
  throw new Error(`${name} is not in the zip`);
}

/** The verified ffmpeg.dll. The zip is taken from <root>/.cache/ffmpeg/, or downloaded there once. */
export async function pinnedDll(root, { download = fetch } = {}) {
  const pin = loadPin(root);
  const electron = JSON.parse(readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
  if (electron !== pin.electron) throw new Error(`ffmpeg pin is for electron ${pin.electron}, installed is ${electron}`);
  const cache = path.join(root, '.cache', 'ffmpeg', pin.asset);
  let zip;
  if (existsSync(cache)) {
    zip = readFileSync(cache);
  } else {
    const res = await download(pin.url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`${pin.asset}: HTTP ${res.status} from ${pin.url}`);
    zip = Buffer.from(await res.arrayBuffer());
  }
  if (sha256(zip) !== pin.zipSha256) throw new Error(`${pin.asset}: SHA-256 ${sha256(zip)} does not match the pinned ${pin.zipSha256}`);
  if (!existsSync(cache)) {
    mkdirSync(path.dirname(cache), { recursive: true });
    writeFileSync(`${cache}.tmp`, zip);
    renameSync(`${cache}.tmp`, cache);
  }
  const dll = zipEntry(zip, 'ffmpeg.dll');
  if (sha256(dll) !== pin.dllSha256) throw new Error(`ffmpeg.dll in ${pin.asset}: SHA-256 ${sha256(dll)} does not match the pinned ${pin.dllSha256}`);
  return dll;
}

/** Replaces <appDir>/ffmpeg.dll. The file being replaced must be the one the pin was reviewed against. */
export async function replaceFfmpeg(root, appDir, options) {
  const pin = loadPin(root);
  const dll = await pinnedDll(root, options);
  const target = path.join(appDir, 'ffmpeg.dll');
  if (!existsSync(target)) throw new Error(`${target} is missing: unexpected Electron layout`);
  const current = sha256(readFileSync(target));
  if (current !== pin.replacesDllSha256 && current !== pin.dllSha256) throw new Error(`${target}: unexpected ffmpeg.dll (SHA-256 ${current})`);
  writeFileSync(target, dll);
  return verifyFfmpeg(root, appDir);
}

/** Problems with the ffmpeg.dll next to the application (empty = it is the pinned one). */
export function verifyFfmpeg(root, appDir) {
  const pin = loadPin(root);
  const target = path.join(appDir, 'ffmpeg.dll');
  if (!existsSync(target)) return ['ffmpeg.dll is missing'];
  const got = sha256(readFileSync(target));
  return got === pin.dllSha256 ? [] : [`ffmpeg.dll is not the pinned non-proprietary build (SHA-256 ${got})`];
}
