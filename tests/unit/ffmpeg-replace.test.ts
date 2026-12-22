import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadPin, pinnedDll, replaceFfmpeg, verifyFfmpeg } from '../../scripts/ffmpeg/lib.mjs';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A zip with one stored entry (the reader does not check CRCs; SHA-256 does that job). */
function zipOf(name: string, body: Buffer): Buffer {
  const n = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + body.length, 16);
  return Buffer.concat([local, n, body, central, n, end]);
}

const NEW = Buffer.from('non-proprietary dll');
const OLD = Buffer.from('proprietary dll');
const ZIP = zipOf('ffmpeg.dll', NEW);

function setup(pin: Record<string, unknown> = {}, electron = '45.2.3') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'andw-ffmpeg-'));
  made.push(root);
  const put = (f: string, c: string | Buffer) => { mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); writeFileSync(path.join(root, f), c); };
  put('third-party/ffmpeg.json', JSON.stringify({ electron: '45.2.3', asset: 'f.zip', url: 'https://github.com/electron/electron/releases/download/v45.2.3/f.zip', zipSha256: sha(ZIP), dllSha256: sha(NEW), replacesDllSha256: sha(OLD), ...pin }));
  put('node_modules/electron/package.json', JSON.stringify({ version: electron }));
  put('app/ffmpeg.dll', OLD);
  return { root, app: path.join(root, 'app'), put };
}
const serve = (body: Buffer, status = 200) => ({ download: async () => ({ ok: status === 200, status, arrayBuffer: async () => new Uint8Array(body).buffer as ArrayBuffer }) });
const dllOf = (app: string) => readFileSync(path.join(app, 'ffmpeg.dll'));

describe('non-proprietary ffmpeg.dll replacement', () => {
  it('replaces the Electron DLL with the pinned one and caches the zip', async () => {
    const { root, app } = setup();
    expect(await replaceFfmpeg(root, app, serve(ZIP))).toEqual([]);
    expect(dllOf(app)).toEqual(NEW);
    expect(await pinnedDll(root, serve(Buffer.from('not used'), 500))).toEqual(NEW);
  });

  it.each([
    ['the download fails', {}, serve(ZIP, 404), '45.2.3', /HTTP 404/],
    ['the zip hash differs', {}, serve(zipOf('ffmpeg.dll', OLD)), '45.2.3', /does not match the pinned/],
    ['the DLL hash differs', { dllSha256: sha(OLD) }, serve(ZIP), '45.2.3', /does not match the pinned/],
    ['the zip has no ffmpeg.dll', { zipSha256: sha(zipOf('other.dll', NEW)) }, serve(zipOf('other.dll', NEW)), '45.2.3', /not in the zip/],
    ['Electron is another version', {}, serve(ZIP), '45.2.4', /installed is 45.2.4/],
    ['the url is not an official release', { url: 'https://example.com/f.zip' }, serve(ZIP), '45.2.3', /official/],
  ])('fails and leaves the file alone when %s', async (_name, pin, source, electron, message) => {
    const { root, app } = setup(pin, electron);
    await expect(replaceFfmpeg(root, app, source)).rejects.toThrow(message);
    expect(dllOf(app)).toEqual(OLD);
  });

  it('fails when the target is missing or is not the reviewed DLL', async () => {
    const { root, app, put } = setup();
    put('app/ffmpeg.dll', 'something else');
    await expect(replaceFfmpeg(root, app, serve(ZIP))).rejects.toThrow(/unexpected ffmpeg.dll/);
    rmSync(path.join(app, 'ffmpeg.dll'));
    await expect(replaceFfmpeg(root, app, serve(ZIP))).rejects.toThrow(/is missing/);
    expect(verifyFfmpeg(root, app)).toEqual(['ffmpeg.dll is missing']);
  });

  it('pins the official asset for the installed Electron', () => {
    const pin = loadPin(process.cwd());
    expect(pin.electron).toBe(JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version);
    expect(pin.url).toContain(`/v${pin.electron}/${pin.asset}`);
    expect(pin.dllSha256).not.toBe(pin.replacesDllSha256);
  });
});
