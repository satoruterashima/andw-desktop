// @vitest-environment jsdom
/**
 * Review fixes: category-name input follows loaded metadata; the search palette ignores
 * Enter/arrow keys while an IME is composing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CategoryNameInput } from '../../src/renderer/components/OrganizeDialog';
import { SearchPalette } from '../../src/renderer/components/SearchPalette';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const setValue = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('CategoryNameInput', () => {
  it('shows the saved name once metadata finishes loading, and blur does not overwrite it with the stale initial value', async () => {
    const onCommit = vi.fn();
    await act(async () => root.render(createElement(CategoryNameInput, { name: 'レビュー待ち(既定名)', onCommit })));
    const input = container.querySelector('input')!;
    expect(input.value).toBe('レビュー待ち(既定名)');

    // Saved (renamed) metadata arrives after mount; the category id is unchanged.
    await act(async () => root.render(createElement(CategoryNameInput, { name: '保存済みの名前', onCommit })));
    expect(input.value).toBe('保存済みの名前');

    await act(async () => { input.focus(); input.blur(); });
    expect(onCommit).not.toHaveBeenCalled(); // no accidental rename
  });

  it('commits a real edit on blur / Enter, and Escape reverts', async () => {
    const onCommit = vi.fn();
    await act(async () => root.render(createElement(CategoryNameInput, { name: '設計', onCommit })));
    const input = container.querySelector('input')!;
    await act(async () => { input.focus(); setValue(input, '設計書'); input.blur(); });
    expect(onCommit).toHaveBeenCalledWith('設計書');

    onCommit.mockClear();
    await act(async () => { input.focus(); setValue(input, '破棄する'); });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(input.value).toBe('設計');
    await act(async () => input.blur());
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('SearchPalette IME handling', () => {
  const items = [{ path: 'docs/a.md', title: '要件定義', dir: 'docs', tags: [] }];
  beforeEach(() => {
    // jsdom has no <dialog> modal support.
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute('open'); };
    Element.prototype.scrollIntoView = () => undefined;
  });

  const key = (el: Element, init: KeyboardEventInit & { keyCode?: number }) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

  it('does not open a document when Enter confirms an IME composition; Enter outside composition does', async () => {
    const onPick = vi.fn();
    vi.useFakeTimers();
    try {
      await act(async () => root.render(createElement(SearchPalette, { open: true, items, onClose: () => undefined, onPick })));
      const input = container.querySelector('input')!;

      // 1. Browser reports the key as part of composition.
      await act(async () => { key(input, { key: 'Enter', isComposing: true }); });
      expect(onPick).not.toHaveBeenCalled();

      // 2. IME keyCode 229 (older engines).
      await act(async () => { key(input, { key: 'Enter', keyCode: 229 }); });
      expect(onPick).not.toHaveBeenCalled();

      // 3. compositionstart … Enter … compositionend, then the browser's late non-composing Enter (Safari order).
      await act(async () => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
      await act(async () => { key(input, { key: 'Enter' }); key(input, { key: 'ArrowDown' }); });
      expect(onPick).not.toHaveBeenCalled();
      await act(async () => { input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); });
      await act(async () => { key(input, { key: 'Enter' }); }); // still within the same tick as compositionend
      expect(onPick).not.toHaveBeenCalled();

      // 4. A later, ordinary Enter selects the active result.
      await act(async () => { vi.runAllTimers(); });
      await act(async () => { key(input, { key: 'Enter' }); });
      expect(onPick).toHaveBeenCalledTimes(1);
      expect(onPick).toHaveBeenCalledWith('docs/a.md');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reopening starts empty BEFORE the dialog is shown: the previous query is never visible / focused when the user types', async () => {
    const seenAtShow: string[] = [];
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      seenAtShow.push(this.querySelector('input')?.value ?? '?');
      this.setAttribute('open', '');
    };
    const render = (open: boolean) => act(async () => root.render(createElement(SearchPalette, { open, items, onClose: () => undefined, onPick: () => undefined })));
    await render(true);
    const input = container.querySelector('input')!;
    await act(async () => { setValue(input, '要件'); });
    expect(input.value).toBe('要件');
    await render(false); // closed (the query stays in state while closed)
    await render(true); // reopened
    expect(seenAtShow).toEqual(['', '']); // the reopened dialog was shown with an empty input, not the stale '要件'
    expect(container.querySelector('input')!.value).toBe('');
  });
});
