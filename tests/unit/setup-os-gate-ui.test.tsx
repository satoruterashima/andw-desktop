import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Overview } from '../../src/renderer/components/Overview';
import type { RootSnapshot } from '../../src/shared/model';

const snapshot: RootSnapshot = {
  rootId: '00000000-0000-0000-0000-000000000000', folderName: 'f', kind: 'quick', title: 'f', definition: { status: 'absent', issues: [] }, projects: [],
  setupTargets: [{ targetId: 'root', kind: 'quick', name: 'f', dirPath: '', definitionPath: 'ANDW.md', status: 'unconfigured', fingerprint: 'a'.repeat(64), reason: 'none' }],
  setupTruncated: false, tree: [], markdownFileCount: 0, treeTruncated: false, loadedAt: '',
};
const render = (platform: string) => {
  (globalThis as unknown as { window: unknown }).window = { andw: { info: { platform, version: 'x' } } };
  return renderToStaticMarkup(<Overview snapshot={snapshot} onSelect={() => undefined} onCopySetup={() => undefined} onStartSetup={() => undefined} />);
};
afterEach(() => { delete (globalThis as unknown as { window?: unknown }).window; });

describe('the create button is only offered where the app can create safely', () => {
  it('Windows: the create button is there', () => {
    const html = render('win32');
    expect(html).toContain('ANDWで初期設定');
    expect(html).not.toContain('setup-os-unsupported');
  });
  it.each(['linux', 'darwin'])('%s: no create button, an explicit "unsupported OS" note; the AI instruction copy stays', (p) => {
    const html = render(p);
    expect(html).not.toContain('data-action="create"');
    expect(html).toContain('このOSではANDW.mdのアプリ内作成に未対応です');
    expect(html).toContain('AIへのセットアップ指示をコピー');
  });
});
