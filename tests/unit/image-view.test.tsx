// @vitest-environment jsdom
/**
 * ImageView must never show a previous image/warning after its own src/docPath
 * props change underneath it: a local image
 * switching to a blocked target (or back), or to a different local image, must
 * synchronously reflect the new target — not linger on stale state.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, useLayoutEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createElement } from 'react';
import { ImageView } from '../../src/renderer/markdown/ImageView';

function setAndwReadImage(impl: (rootId: string, path: string) => Promise<unknown>) {
  (globalThis as unknown as { window: { andw: unknown } }).window.andw = { readImage: vi.fn(impl) };
}

async function mountAndFlush(container: HTMLElement, root: Root, props: { src: string; alt: string; rootId: string; docPath: string }) {
  await act(async () => {
    root.render(createElement(ImageView, props));
    await Promise.resolve();
    await Promise.resolve();
  });
  return container.querySelector('img, .md-image-placeholder');
}

describe('ImageView (prop-change races)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  it('local -> blocked: the previous ready image is replaced, not left on screen', async () => {
    setAndwReadImage(async () => ({ ok: true, dataUrl: 'data:image/png;base64,AAAA' }));
    let el = await mountAndFlush(container, root, { src: 'a.png', alt: 'a', rootId: 'r1', docPath: 'docs/x.md' });
    expect(el?.tagName).toBe('IMG');

    el = await mountAndFlush(container, root, { src: 'https://evil.example/a.png', alt: 'a', rootId: 'r1', docPath: 'docs/x.md' });
    expect(el?.className).toBe('md-image-placeholder');
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('外部URLの画像は自動取得しません');
  });

  it('blocked -> local: the previous blocked warning is replaced once the image loads', async () => {
    setAndwReadImage(async () => ({ ok: true, dataUrl: 'data:image/png;base64,BBBB' }));
    let el = await mountAndFlush(container, root, { src: '/etc/passwd.png', alt: 'a', rootId: 'r1', docPath: 'docs/x.md' });
    expect(el?.className).toBe('md-image-placeholder');

    el = await mountAndFlush(container, root, { src: 'b.png', alt: 'a', rootId: 'r1', docPath: 'docs/x.md' });
    expect(el?.tagName).toBe('IMG');
    expect((el as HTMLImageElement).src).toBe('data:image/png;base64,BBBB');
  });

  it('document change: switching to a different local image (new docPath) refetches and never shows the old one', async () => {
    const calls: string[] = [];
    setAndwReadImage(async (_rootId, path) => {
      calls.push(path);
      return { ok: true, dataUrl: `data:image/png;base64,${path}` };
    });
    let el = await mountAndFlush(container, root, { src: 'img.png', alt: 'a', rootId: 'r1', docPath: 'docs/a/spec.md' });
    expect((el as HTMLImageElement).src).toContain('docs/a/img.png');

    el = await mountAndFlush(container, root, { src: 'img.png', alt: 'a', rootId: 'r1', docPath: 'docs/b/spec.md' });
    expect((el as HTMLImageElement).src).toContain('docs/b/img.png');
    expect(calls).toEqual(['docs/a/img.png', 'docs/b/img.png']);
  });

  it('reload with unchanged props does not re-fetch and keeps showing the current image', async () => {
    const readImage = vi.fn(async () => ({ ok: true, dataUrl: 'data:image/png;base64,CCCC' }));
    setAndwReadImage(readImage);
    const props = { src: 'img.png', alt: 'a', rootId: 'r1', docPath: 'docs/spec.md' };
    await mountAndFlush(container, root, props);
    expect(readImage).toHaveBeenCalledTimes(1);

    // Simulate a document reload that re-renders the same resolved image.
    const el = await mountAndFlush(container, root, { ...props });
    expect(el?.tagName).toBe('IMG');
    expect(readImage).toHaveBeenCalledTimes(1);
  });

  it('a slow in-flight local fetch does not clobber a faster, later blocked classification', async () => {
    let resolveSlow: (v: unknown) => void = () => {};
    setAndwReadImage(() => new Promise((resolve) => { resolveSlow = resolve; }));
    await act(async () => {
      root.render(createElement(ImageView, { src: 'slow.png', alt: 'a', rootId: 'r1', docPath: 'docs/x.md' }));
    });
    await act(async () => {
      root.render(createElement(ImageView, { src: 'https://evil.example/x.png', alt: 'a', rootId: 'r1', docPath: 'docs/x.md' }));
      await Promise.resolve();
    });
    expect(container.querySelector('.md-image-placeholder')).not.toBeNull();

    // The stale slow fetch resolving afterwards must not resurrect a `ready` image.
    await act(async () => {
      resolveSlow({ ok: true, dataUrl: 'data:image/png;base64,STALE' });
      await Promise.resolve();
    });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.md-image-placeholder')).not.toBeNull();
  });
});

describe('ImageView (no stale frame in the commit right after a props change)', () => {
  it('never paints the previous image/root in any commit, including before effects run', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    setAndwReadImage(async (rootId, path) => ({ ok: true, dataUrl: `data:image/png;base64,${rootId}:${path}` }));

    // Records the DOM at every commit (layout effects run in the commit,
    // before passive effects such as ImageView's fetch effect).
    const snapshots: string[] = [];
    function Probe({ children }: { children: ReactNode }) {
      useLayoutEffect(() => {
        snapshots.push(container.innerHTML);
      });
      return children;
    }
    const render = (props: { src: string; rootId: string; docPath: string }) =>
      act(async () => {
        root.render(createElement(Probe, null, createElement(ImageView, { alt: 'a', ...props })));
        await Promise.resolve();
        await Promise.resolve();
      });

    await render({ src: 'one.png', rootId: 'rootA', docPath: 'docs/x.md' });
    expect(container.innerHTML).toContain('rootA:docs/one.png');

    snapshots.length = 0;
    await render({ src: 'two.png', rootId: 'rootA', docPath: 'docs/x.md' });
    await render({ src: 'two.png', rootId: 'rootB', docPath: 'docs/x.md' });
    await render({ src: 'https://evil.example/x.png', rootId: 'rootB', docPath: 'docs/x.md' });

    // First commit after each switch must already be free of the old target's image.
    expect(snapshots[0]).not.toContain('rootA:docs/one.png');
    const afterRootChange = snapshots.findIndex((s) => s.includes('rootA:docs/two.png'));
    const rootBFirst = snapshots.findIndex((s, i) => i > afterRootChange && s.includes('rootB'));
    expect(snapshots.slice(afterRootChange + 1, rootBFirst === -1 ? undefined : rootBFirst)).not.toContainEqual(expect.stringContaining('rootA:docs/two.png'));
    // And the blocked state never shows any previously fetched image.
    expect(snapshots.at(-1)).not.toContain('data:image');
    expect(container.textContent).toContain('外部URLの画像は自動取得しません');
  });
});
