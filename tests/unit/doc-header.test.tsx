// @vitest-environment jsdom
/**
 * Header update time, editable tags (multi-add, dedupe, limit, IME, failure notice),
 * and staged document switching (exit → enter) that never shows a stale or intermediate document.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DocumentPane, formatDate, type DocState } from '../../src/renderer/components/DocumentPane';
import { DocTags, splitTagInput } from '../../src/renderer/components/DocTags';
import { parseMarkdown } from '../../src/renderer/markdown/parse';
import { MAX_TAGS_PER_DOC } from '../../src/shared/metadata';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  (window as unknown as { andw: unknown }).andw = { checkLinks: vi.fn(async () => []), copyText: vi.fn(async () => true), readImage: vi.fn() };
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.documentElement.style.removeProperty('--andw-dur-exit');
});

const ready = (path: string, content: string, modifiedAt = '2026-11-07T09:30:00.000Z'): DocState => ({
  status: 'ready',
  path,
  result: { ok: true, path, content, size: content.length, modifiedAt },
  parsed: parseMarkdown(content),
});
const loading = (path: string): DocState => ({ status: 'loading', path });
const baseProps = { entryFor: () => null, rootId: 'r', theme: 'codex-ice-dark' as const, links: { onAnchor: () => undefined, onDocument: () => undefined, onExternal: () => undefined, onBlocked: () => undefined, onFolder: () => undefined, hasFolder: () => false }, onRetry: () => undefined };
const render = (state: DocState, extra: object = {}) => act(async () => root.render(createElement(DocumentPane, { state, ...baseProps, ...extra })));

describe('document header: last update (modifiedAt, local time)', () => {
  it('shows the update date/time right after the reading time, then the size', async () => {
    await render(ready('docs/a.md', '# 題名\n\n' + '本文。'.repeat(300)));
    const facts = [...container.querySelectorAll('.doc-meta-facts > span')].map((el) => el.className);
    expect(facts).toEqual(['fact-reading', 'fact-updated', 'fact-size']);
    const updated = container.querySelector('.fact-updated')!;
    expect(updated.textContent).toBe(`更新 ${formatDate('2026-11-07T09:30:00.000Z')}`);
    expect(updated.textContent).toMatch(/更新 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/);
  });

  it('falls back to a safe label for a missing or invalid date and never shows "Invalid Date"', async () => {
    await render(ready('docs/a.md', '# 題名\n\n本文', 'not-a-date'));
    expect(container.querySelector('.fact-updated')!.textContent).toBe('更新日不明');
    expect(container.textContent).not.toContain('Invalid');
    expect(formatDate('')).toBe('');
  });

  it('an empty document still shows its update time (no reading time)', async () => {
    await render(ready('docs/empty.md', ''));
    expect(container.querySelector('.fact-reading')).toBeNull();
    expect(container.querySelector('.fact-updated')!.textContent).toContain('更新');
  });
});

describe('staged document switching', () => {
  const title = () => container.querySelector('[data-andw-document] h1')?.textContent ?? container.querySelector('.doc-skeleton') ? '(skeleton)' : '';
  const shownTitle = () => container.querySelector('[data-andw-document] h1')?.textContent ?? null;

  it('plays an exit for the old document, then shows the LATEST target: rapid clicks never reveal intermediate documents', async () => {
    vi.useFakeTimers();
    try {
      document.documentElement.style.setProperty('--andw-dur-exit', '140ms');
      const onShown = vi.fn();
      await render(ready('a.md', '# A\n\n本文'), { onShown });
      expect(shownTitle()).toBe('A');

      await render(loading('b.md'), { onShown });
      expect(container.querySelector('.doc-sheet')!.classList.contains('is-leaving')).toBe(true);
      expect(shownTitle()).toBe('A'); // still the old one, leaving
      await render(loading('c.md'), { onShown });
      await render(ready('d.md', '# D\n\n本文'), { onShown });
      expect(shownTitle()).toBe('A');

      await act(async () => { vi.advanceTimersByTime(150); });
      expect(shownTitle()).toBe('D');
      expect(container.querySelector('.is-leaving')).toBeNull();
      const seen = onShown.mock.calls.map((c) => (c[0] as DocState).path);
      expect(seen).not.toContain('b.md');
      expect(seen).not.toContain('c.md');
      expect(seen.at(-1)).toBe('d.md');
    } finally {
      vi.useRealTimers();
    }
  });

  it('header (project / tags) always belongs to the document whose body is on screen — never old body + new tags', async () => {
    vi.useFakeTimers();
    try {
      document.documentElement.style.setProperty('--andw-dur-exit', '140ms');
      const proj = (name: string) => ({ id: name, name }) as never;
      const entryFor = (p: string) => ({ doc: { id: p, role: 'other', path: p } as never, project: proj(p === 'a.md' ? 'ProjA' : 'ProjB') });
      const tagEditorFor = (p: string) => ({ tags: [p === 'a.md' ? 'tagA' : 'tagB'], suggestions: [], saveFailed: false, onChange: () => undefined });
      const extra = { entryFor, tagEditorFor };
      await render(ready('a.md', '# A\n\n本文'), extra);
      await render(loading('b.md'), extra); // exit playing, target is already b.md
      expect(shownTitle()).toBe('A');
      expect(container.querySelector('.doc-meta-project')!.textContent).toBe('ProjA');
      expect(container.textContent).toContain('tagA');
      expect(container.textContent).not.toContain('tagB');
      await render(ready('b.md', '# B\n\n本文'), extra);
      await act(async () => { vi.advanceTimersByTime(150); });
      expect(shownTitle()).toBe('B');
      expect(container.querySelector('.doc-meta-project')!.textContent).toBe('ProjB');
      expect(container.textContent).toContain('tagB');
      expect(container.textContent).not.toContain('tagA');
    } finally {
      vi.useRealTimers();
    }
  });

  it('clicks spaced 60ms apart (each slower than the first exit would finish) still never reveal an intermediate document', async () => {
    vi.useFakeTimers();
    try {
      document.documentElement.style.setProperty('--andw-dur-exit', '140ms');
      const onShown = vi.fn();
      await render(ready('a.md', '# A\n\n本文'), { onShown });
      await render(ready('b.md', '# B\n\n本文'), { onShown });
      await act(async () => { vi.advanceTimersByTime(60); });
      await render(ready('c.md', '# C\n\n本文'), { onShown });
      await act(async () => { vi.advanceTimersByTime(60); }); // 120ms: the first exit (112ms) would already have swapped to B or C
      expect(shownTitle()).toBe('A');
      await render(ready('d.md', '# D\n\n本文'), { onShown });
      await act(async () => { vi.advanceTimersByTime(60); });
      expect(shownTitle()).toBe('A');
      await act(async () => { vi.advanceTimersByTime(40); });
      expect(shownTitle()).toBe('D');
      expect(onShown.mock.calls.map((c) => (c[0] as DocState).path)).not.toContain('b.md');
      expect(onShown.mock.calls.map((c) => (c[0] as DocState).path)).not.toContain('c.md');
    } finally {
      vi.useRealTimers();
    }
  });

  it('without an exit (Off / Subtle) the old document stays until the new one is ready — no skeleton flash; a slow load shows the skeleton', async () => {
    vi.useFakeTimers();
    try {
      document.documentElement.style.setProperty('--andw-dur-exit', '0ms');
      await render(ready('a.md', '# A\n\n本文'));
      await render(loading('b.md'));
      expect(shownTitle()).toBe('A');
      expect(container.querySelector('.doc-skeleton')).toBeNull();
      await render(ready('b.md', '# B\n\n本文'));
      expect(shownTitle()).toBe('B'); // fast load: straight from A to B

      await render(loading('c.md'));
      await act(async () => { vi.advanceTimersByTime(300); });
      expect(container.querySelector('.doc-skeleton')).not.toBeNull(); // slow load: feedback
      await render(ready('c.md', '# C\n\n本文'));
      expect(shownTitle()).toBe('C');
    } finally {
      vi.useRealTimers();
    }
  });

  it('swaps immediately when the exit duration is 0 (Motion off / Subtle)', async () => {
    document.documentElement.style.setProperty('--andw-dur-exit', '0ms');
    await render(ready('a.md', '# A\n\n本文'));
    await render(ready('b.md', '# B\n\n本文'));
    expect(shownTitle()).toBe('B');
    expect(container.querySelector('.is-leaving')).toBeNull();
  });

  it('reloading the same file keeps the content on screen (no skeleton flash) and updates in place', async () => {
    document.documentElement.style.setProperty('--andw-dur-exit', '140ms');
    await render(ready('a.md', '# A\n\n本文', '2026-11-07T09:30:00.000Z'));
    await render(loading('a.md'));
    expect(shownTitle()).toBe('A');
    expect(container.querySelector('.doc-skeleton')).toBeNull();
    await render(ready('a.md', '# A2\n\n本文', '2026-11-08T10:00:00.000Z'));
    expect(shownTitle()).toBe('A2');
    expect(container.querySelector('.fact-updated')!.textContent).toBe(`更新 ${formatDate('2026-11-08T10:00:00.000Z')}`);
    void title;
  });
});

describe('DocTags (header tag editor)', () => {
  const setValue = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const key = (el: Element, init: KeyboardEventInit & { keyCode?: number }) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const mount = async (editor: Partial<Parameters<typeof DocTags>[0]['editor']> = {}) => {
    const onChange = vi.fn();
    await act(async () => root.render(createElement(DocTags, { editor: { tags: [], suggestions: [], saveFailed: false, onChange, ...editor } })));
    return onChange;
  };
  const open = async () => {
    await act(async () => (container.querySelector('.doc-tag-add') as HTMLButtonElement).click());
    return container.querySelector('input')!;
  };

  it('adds several tags at once ("a, b、c"), de-duplicates, and reports the result', async () => {
    expect(splitTagInput('a, b、c ,, a')).toEqual(['a', 'b', 'c', 'a']);
    const onChange = await mount({ tags: ['x'] });
    const input = await open();
    await act(async () => { setValue(input, 'a, b、x'); });
    await act(async () => { key(input, { key: 'Enter' }); });
    expect(onChange).toHaveBeenCalledWith(['x', 'a', 'b']);
    expect(container.querySelector('[role="status"]')!.textContent).toContain('タグ「a」「b」を追加しました');
  });

  it('shows the count against the 20-tag limit and blocks the 21st', async () => {
    const full = Array.from({ length: MAX_TAGS_PER_DOC }, (_, i) => `t${i}`);
    await mount({ tags: full });
    expect((container.querySelector('.doc-tag-add') as HTMLButtonElement).disabled).toBe(true);
    const onChange = await mount({ tags: full.slice(0, MAX_TAGS_PER_DOC - 1) });
    const input = await open();
    expect(container.querySelector('.doc-tag-count')!.textContent).toBe(`${MAX_TAGS_PER_DOC - 1}/${MAX_TAGS_PER_DOC}`);
    await act(async () => { setValue(input, 'p, q'); });
    await act(async () => { key(input, { key: 'Enter' }); });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0]![0] as string[]).length).toBe(MAX_TAGS_PER_DOC); // only one of the two fit
  });

  it('IME: Enter while composing (events, isComposing, or keyCode 229) does not add the tag', async () => {
    vi.useFakeTimers();
    try {
      const onChange = await mount();
      const input = await open();
      await act(async () => { setValue(input, 'にほん'); });
      await act(async () => { key(input, { key: 'Enter', isComposing: true }); });
      await act(async () => { key(input, { key: 'Enter', keyCode: 229 }); });
      await act(async () => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
      await act(async () => { key(input, { key: 'Enter' }); });
      await act(async () => { input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); });
      await act(async () => { key(input, { key: 'Enter' }); }); // same tick as compositionend (Safari order)
      expect(onChange).not.toHaveBeenCalled();
      await act(async () => { vi.runAllTimers(); });
      await act(async () => { key(input, { key: 'Enter' }); });
      expect(onChange).toHaveBeenCalledWith(['にほん']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('removes a tag, closes on Escape, and never claims success when the save failed', async () => {
    const onChange = await mount({ tags: ['a', 'b'], saveFailed: true });
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('保存できませんでした');
    await act(async () => (container.querySelector('button[aria-label="タグ a を外す"]') as HTMLButtonElement).click());
    expect(onChange).toHaveBeenCalledWith(['b']);
    const input = await open();
    await act(async () => { key(input, { key: 'Escape' }); });
    expect(container.querySelector('input')).toBeNull();
  });
});
