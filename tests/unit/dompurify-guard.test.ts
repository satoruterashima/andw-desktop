// @vitest-environment jsdom
/**
 * Guard for the DOMPurify security fix (GHSA-hrxw-jjj6-2g2j fixed in 3.5.0, GHSA-qm7q-q8h9-jg8q fixed in 3.4.18).
 * DOMPurify reaches the app only through Mermaid, which imports it as an external module (the copy in node_modules is
 * the one that is bundled). These tests keep three things true: the resolved version is a fixed one, the Mermaid
 * configuration in the sandbox frame does not enable anything that those advisories need, and a `%%{init}%%` directive
 * in a (possibly hostile) document cannot switch the security level or inject a DOMPurify config.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const MIN_DOMPURIFY = [3, 5, 0] as const;
const parse = (v: string): number[] => v.split('-')[0]!.split('.').map(Number);
function atLeast(v: string, min: readonly number[]): boolean {
  const a = parse(v);
  for (let i = 0; i < min.length; i++) {
    if ((a[i] ?? 0) !== min[i]) return (a[i] ?? 0) > min[i]!;
  }
  return true;
}

const sandboxMain = readFileSync('src/renderer/mermaid-sandbox/main.ts', 'utf8');

describe('DOMPurify version (security fix)', () => {
  it('the installed dompurify is >= 3.5.0 (fixes both advisories)', () => {
    const v = JSON.parse(readFileSync('node_modules/dompurify/package.json', 'utf8')).version as string;
    expect(atLeast(v, MIN_DOMPURIFY), `installed dompurify ${v}`).toBe(true);
  });
  it('package-lock.json has exactly one dompurify entry and it is >= 3.5.0', () => {
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { version?: string }> };
    const entries = Object.entries(lock.packages).filter(([k]) => k.endsWith('node_modules/dompurify'));
    expect(entries.map(([k]) => k)).toEqual(['node_modules/dompurify']);
    expect(atLeast(entries[0]![1].version!, MIN_DOMPURIFY)).toBe(true);
  });
  it('dompurify is not a direct dependency (it comes in through mermaid; package.json is unchanged by the fix)', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; overrides?: unknown };
    expect(pkg.dependencies?.dompurify).toBeUndefined();
    expect(pkg.devDependencies?.dompurify).toBeUndefined();
    expect(pkg.overrides).toBeUndefined();
  });
  it('mermaid imports dompurify as an external module, so the node_modules copy is the one that is bundled', () => {
    const dir = 'node_modules/mermaid/dist/chunks/mermaid.core';
    const importing = readdirSync(dir).filter((f) => f.endsWith('.mjs') && /from\s*['"]dompurify['"]/.test(readFileSync(path.join(dir, f), 'utf8')));
    expect(importing.length).toBeGreaterThan(0);
    const core = readFileSync('node_modules/mermaid/dist/mermaid.core.mjs', 'utf8');
    expect(core).not.toMatch(/dompurify@3\.\d+\.\d+/); // no pre-bundled copy in the entry we resolve
  });
  it('THIRD_PARTY_LICENSES.md names the resolved dompurify version (both places)', () => {
    const v = JSON.parse(readFileSync('node_modules/dompurify/package.json', 'utf8')).version as string;
    const doc = readFileSync('THIRD_PARTY_LICENSES.md', 'utf8');
    expect(doc).toContain(`| dompurify | ${v} |`);
    expect(doc).toContain(`### 3.2 dompurify ${v} `);
  });
});

describe('Mermaid configuration in the sandbox frame', () => {
  it("keeps securityLevel 'strict' and never enables the loose levels", () => {
    expect(sandboxMain).toMatch(/securityLevel:\s*'strict'/);
    expect(sandboxMain).not.toMatch(/securityLevel:\s*['"](loose|antiscript|sandbox)['"]/);
    expect(sandboxMain.match(/securityLevel/g)).toHaveLength(1); // exactly one place sets it
  });
  it('does not set dompurifyConfig / SAFE_FOR_TEMPLATES anywhere in the app source', () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const offenders = walk('src')
      .filter((f) => /\.(ts|tsx|js|mjs)$/.test(f))
      .filter((f) => /SAFE_FOR_TEMPLATES|dompurifyConfig|from\s+['"]dompurify['"]/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
  it('the resolved Mermaid config (after the real initialize call) is strict with no dompurifyConfig', async () => {
    const mermaid = (await import('mermaid')).default;
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', maxTextSize: 20_000, maxEdges: 400 });
    const c = mermaid.mermaidAPI.getConfig();
    expect(c.securityLevel).toBe('strict');
    expect(c.dompurifyConfig).toBeUndefined();
  });
  it('an %%{init}%% directive cannot change securityLevel or inject dompurifyConfig (control: a harmless key is applied)', async () => {
    const mermaid = (await import('mermaid')).default;
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', maxTextSize: 20_000, maxEdges: 400 });
    const hostile = '%%{init: {"securityLevel":"loose","dompurifyConfig":{"SAFE_FOR_TEMPLATES":true,"ADD_TAGS":["script"]},"theme":"forest"}}%%\nflowchart TD\nA-->B';
    await mermaid.parse(hostile);
    const c = mermaid.mermaidAPI.getConfig();
    expect(c.theme).toBe('forest'); // control: the directive channel is live, so the two assertions below are meaningful
    expect(c.securityLevel).toBe('strict');
    expect(c.dompurifyConfig).toBeUndefined();
  });
});
