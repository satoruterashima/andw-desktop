/**
 * In-preview link navigation. Clicking a toc entry / in-document link / footnote reference inside the print preview
 * scrolls the preview's own scroll area to the target: it never lets the browser follow the fragment (which would change the URL hash,
 * add a history entry, or resolve to an element of the hidden reading view behind the dialog).
 * The helper is a pure DOM function so it can be unit-tested without React.
 */

export interface PreviewNavOptions {
  /** Smooth scrolling (default). Pass false when motion is off / reduced. */
  smooth?: boolean;
}

/** Whether the app wants animated scrolling: not when the app's motion is off or the OS asks for reduced motion. */
export function previewSmoothScroll(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-motion') === 'off') return false;
  return !(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/**
 * Handles `href` when it is an in-page fragment. Returns true when the fragment was consumed (the caller must `preventDefault()`),
 * false for anything that is not a fragment. A fragment whose target does not exist is consumed too: nothing scrolls and nothing navigates.
 * The target is looked up only inside `root`, so a duplicate id elsewhere in the document is never matched.
 */
export function scrollPrintPreviewToFragment(root: HTMLElement, scrollContainer: HTMLElement, href: string, options: PreviewNavOptions = {}): boolean {
  if (!href.startsWith('#')) return false;
  const raw = href.slice(1);
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // malformed percent-encoding: the raw spelling may still be a real id (e.g. a heading containing "%")
  }
  const all = Array.from(root.querySelectorAll<HTMLElement>('[id]'));
  const target = all.find((el) => el.id === raw) ?? all.find((el) => el.id === decoded);
  if (!target) return true;
  const containerRect = scrollContainer.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  scrollContainer.scrollTo({ top: scrollContainer.scrollTop + targetRect.top - containerRect.top, behavior: options.smooth === false ? 'auto' : 'smooth' });
  // Keyboard / screen-reader users land on the target, without a second (page-level) scroll.
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
  return true;
}
