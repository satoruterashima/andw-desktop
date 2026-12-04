// Checks the SHIPPED ANDW.exe (release/win-unpacked/ANDW.exe), unmodified — unlike tests/e2e/packaged-smoke.spec.ts, which
// needs a copy with the nodeCliInspect fuse re-enabled. Opens windows: run it on an isolated / hidden desktop.
// User data always goes to a fresh temporary folder (ANDW_USER_DATA_DIR); the real %APPDATA%\ANDW is never used.
//   1. PE header: x64, GUI subsystem, ASLR (dynamic base, high entropy), DEP (NX compatible), Control Flow Guard.
//   2. Normal launch: the app window loads andw-app://bundle/index.html and renders (read through the Chromium
//      remote-debugging port, a Chromium switch that the fuses do not cover; the executable is not modified).
//   3. Fuses in effect: `--inspect` opens no inspector port; ELECTRON_RUN_AS_NODE=1 does not run Node code;
//      NODE_OPTIONS=--require is ignored.
// Usage: node scripts/verify-packaged-exe.mjs [path to ANDW.exe]   -> prints JSON, exits 1 on a failure.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const EXE = path.resolve(process.argv[2] ?? 'release/win-unpacked/ANDW.exe');
const VERSION = JSON.parse(readFileSync('package.json', 'utf8')).version;
const results = {};
const problems = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (p) => mkdtempSync(path.join(os.tmpdir(), p));
const kill = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ } };
// A just-killed Chromium process tree can keep files in its user-data folder open for a moment: retry, and if the folder
// still cannot be removed, record it (it is a temporary folder under %TEMP%) instead of aborting the checks.
const leftovers = [];
const removeTemp = (dir) => {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (e) { leftovers.push(`${dir} (${e.code ?? e.message})`); }
};
const portOpen = (port) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
  s.setTimeout(1500, () => { s.destroy(); resolve(false); });
});

// 1. PE header
{
  const b = readFileSync(EXE);
  const pe = b.readUInt32LE(0x3c);
  if (b.toString('latin1', pe, pe + 4) !== 'PE\0\0') problems.push('not a PE file');
  const machine = b.readUInt16LE(pe + 4);
  const opt = pe + 24;
  const magic = b.readUInt16LE(opt);
  const subsystem = b.readUInt16LE(opt + 68);
  const dll = b.readUInt16LE(opt + 70);
  const flags = {
    highEntropyVA: !!(dll & 0x0020), dynamicBase: !!(dll & 0x0040), nxCompat: !!(dll & 0x0100), guardCF: !!(dll & 0x4000), terminalServerAware: !!(dll & 0x8000),
  };
  results.pe = { machine: machine === 0x8664 ? 'x64' : `0x${machine.toString(16)}`, format: magic === 0x20b ? 'PE32+' : `0x${magic.toString(16)}`, subsystem: subsystem === 2 ? 'Windows GUI' : subsystem, ...flags };
  if (machine !== 0x8664) problems.push('not x64');
  if (subsystem !== 2) problems.push('not a GUI executable');
  for (const k of ['highEntropyVA', 'dynamicBase', 'nxCompat', 'guardCF']) if (!flags[k]) problems.push(`PE flag missing: ${k}`);
}

// 2. Normal launch
{
  const ud = tmp('andw-exe-ud-');
  const child = spawn(EXE, ['--remote-debugging-port=0'], { env: { ...process.env, ANDW_USER_DATA_DIR: ud, ELECTRON_ENABLE_LOGGING: '0' }, stdio: 'ignore' });
  try {
    const portFile = path.join(ud, 'DevToolsActivePort');
    for (let i = 0; i < 60 && !existsSync(portFile); i++) await sleep(500);
    if (!existsSync(portFile)) throw new Error('the app did not start (no DevToolsActivePort within 30 s)');
    const port = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
    // Attach to the PAGE target only (Chrome DevTools Protocol over its own WebSocket). Attaching to the whole browser with
    // Playwright's connectOverCDP was not reliable against Electron (it hung once after the WebSocket had connected).
    let target;
    for (let i = 0; i < 60 && !target; i++) {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
      target = list.find((t) => t.type === 'page' && String(t.url).startsWith('andw-app://'));
      if (!target) await sleep(500);
    }
    if (!target) throw new Error('no andw-app:// page target');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('CDP WebSocket error')); });
    let seq = 0;
    const evaluate = (expression) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => reject(new Error(`CDP timeout: ${expression}`)), 15_000);
      const onMessage = (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener('message', onMessage);
        resolve(msg.result?.result?.value);
      };
      ws.addEventListener('message', onMessage);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    let rendered = false;
    for (let i = 0; i < 60 && !rendered; i++) {
      rendered = await evaluate("document.querySelector('.app') !== null");
      if (!rendered) await sleep(500);
    }
    results.launch = {
      url: target.url,
      title: await evaluate('document.title'),
      appRendered: rendered,
      version: await evaluate('window.andw && window.andw.info && window.andw.info.version'),
      nodeInRenderer: await evaluate("typeof window.require !== 'undefined' || typeof window.process !== 'undefined'"),
    };
    ws.close();
    if (!rendered) problems.push('the app UI (.app) did not render within 30 s');
    if (results.launch.url !== 'andw-app://bundle/index.html') problems.push(`unexpected start URL ${results.launch.url}`);
    if (results.launch.version !== VERSION) problems.push(`version shown ${results.launch.version} != ${VERSION}`);
    if (results.launch.nodeInRenderer) problems.push('Node globals visible in the renderer');
  } catch (e) {
    problems.push(`normal launch: ${e.message}`);
  } finally {
    kill(child.pid);
    await sleep(1000);
    removeTemp(ud);
  }
}

// 3. Fuses in effect
async function runFor(ms, args, env) {
  const ud = tmp('andw-exe-fuse-');
  const child = spawn(EXE, args, { env: { ...process.env, ANDW_USER_DATA_DIR: ud, ELECTRON_ENABLE_LOGGING: '0', ...env }, stdio: 'ignore' });
  await sleep(ms);
  return { ud, stop: async () => { kill(child.pid); await sleep(1000); removeTemp(ud); } };
}
{
  const port = 9339;
  const r = await runFor(8000, [`--inspect=${port}`], {});
  results.inspectPortOpen = await portOpen(port);
  await r.stop();
  if (results.inspectPortOpen) problems.push('--inspect opened an inspector port (nodeCliInspect fuse not in effect)');
}
{
  const dir = tmp('andw-exe-marker-');
  const marker = path.join(dir, 'run-as-node.txt');
  const code = `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`;
  const r = await runFor(8000, ['-e', code], { ELECTRON_RUN_AS_NODE: '1' });
  results.runAsNodeExecuted = existsSync(marker);
  await r.stop();
  removeTemp(dir);
  if (results.runAsNodeExecuted) problems.push('ELECTRON_RUN_AS_NODE ran Node code (runAsNode fuse not in effect)');
}
{
  const dir = tmp('andw-exe-marker-');
  const marker = path.join(dir, 'node-options.txt');
  const inject = path.join(dir, 'inject.cjs');
  writeFileSync(inject, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`);
  const r = await runFor(8000, [], { NODE_OPTIONS: `--require "${inject}"` });
  results.nodeOptionsExecuted = existsSync(marker);
  await r.stop();
  removeTemp(dir);
  if (results.nodeOptionsExecuted) problems.push('NODE_OPTIONS --require ran (nodeOptions fuse not in effect)');
}

console.log(JSON.stringify({ exe: path.relative(process.cwd(), EXE), results, problems, leftoverTempFolders: leftovers }, null, 1));
process.exit(problems.length ? 1 : 0);
