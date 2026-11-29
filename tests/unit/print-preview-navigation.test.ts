// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { scrollPrintPreviewToFragment } from '../../src/renderer/print/preview-nav';

describe('print preview fragment navigation', () => {
  it('resolves a duplicate id only inside the preview scroll root', () => {
    const reader = document.createElement('h2');
    reader.id = 'same-heading';
    document.body.append(reader);
    const root = document.createElement('div');
    const scroll = document.createElement('div');
    const heading = document.createElement('h2');
    heading.id = 'same-heading';
    root.append(scroll, heading);
    document.body.append(root);
    vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect);
    vi.spyOn(heading, 'getBoundingClientRect').mockReturnValue({ top: 260 } as DOMRect);
    const scrollTo = vi.fn();
    Object.defineProperty(scroll, 'scrollTo', { value: scrollTo });

    expect(scrollPrintPreviewToFragment(root, scroll, '#same-heading')).toBe(true);
    expect(scrollTo).toHaveBeenCalledWith({ top: 160, behavior: 'smooth' });
    expect(document.querySelectorAll('#same-heading')).toHaveLength(2);
  });

  it('prevents fallback for missing or malformed fragments and ignores external links', () => {
    const root = document.createElement('div');
    const scroll = document.createElement('div');
    const scrollTo = vi.fn();
    Object.defineProperty(scroll, 'scrollTo', { value: scrollTo });
    expect(scrollPrintPreviewToFragment(root, scroll, '#missing')).toBe(true);
    expect(scrollPrintPreviewToFragment(root, scroll, '#%E0%A4%A')).toBe(true);
    expect(scrollPrintPreviewToFragment(root, scroll, 'https://example.com')).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  const setup = (id: string) => {
    const root = document.createElement('div');
    const scroll = document.createElement('div');
    const heading = document.createElement('h2');
    heading.id = id;
    root.append(scroll, heading);
    document.body.append(root);
    vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue({ top: 0 } as DOMRect);
    vi.spyOn(heading, 'getBoundingClientRect').mockReturnValue({ top: 50 } as DOMRect);
    const scrollTo = vi.fn();
    Object.defineProperty(scroll, 'scrollTo', { value: scrollTo });
    return { root, scroll, heading, scrollTo };
  };

  it('finds Japanese ids whether the href is raw or percent-encoded, and ids that contain a literal "%"', () => {
    const jp = setup('pdf-目的');
    expect(scrollPrintPreviewToFragment(jp.root, jp.scroll, '#pdf-目的')).toBe(true);
    expect(scrollPrintPreviewToFragment(jp.root, jp.scroll, '#' + encodeURIComponent('pdf-目的'))).toBe(true);
    expect(jp.scrollTo).toHaveBeenCalledTimes(2);
    const pct = setup('pdf-100%');
    expect(scrollPrintPreviewToFragment(pct.root, pct.scroll, '#pdf-100%')).toBe(true);
    expect(pct.scrollTo).toHaveBeenCalledWith({ top: 50, behavior: 'smooth' });
  });

  it('moves focus to the target (keyboard / screen-reader users) without a page-level scroll, and honours "no motion"', () => {
    const t = setup('pdf-fn-1');
    const focus = vi.spyOn(t.heading, 'focus');
    expect(scrollPrintPreviewToFragment(t.root, t.scroll, '#pdf-fn-1', { smooth: false })).toBe(true);
    expect(t.scrollTo).toHaveBeenCalledWith({ top: 50, behavior: 'auto' });
    expect(t.heading.getAttribute('tabindex')).toBe('-1');
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(t.heading);
  });

  it('never touches the URL hash or history', () => {
    const before = [location.href, history.length] as const;
    const t = setup('pdf-x');
    scrollPrintPreviewToFragment(t.root, t.scroll, '#pdf-x');
    scrollPrintPreviewToFragment(t.root, t.scroll, '#missing');
    expect([location.href, history.length]).toEqual(before);
  });
});
