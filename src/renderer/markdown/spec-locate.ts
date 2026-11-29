import type { SpecTarget } from './spec-index';

/**
 * Resolves an index target to an element of the rendered document. Read-only DOM lookup: nothing in the document is changed.
 * Returns the exact element when it can be found (a diagram, a table row's ID cell, a list item, a heading); the caller falls
 * back to `fallbackId` (a real heading id) otherwise.
 */
export function locateSpecTarget(root: ParentNode, target: SpecTarget): HTMLElement | null {
  const doc = root.querySelector('[data-andw-document]') ?? root;
  switch (target.type) {
    case 'heading':
      return document.getElementById(target.id);
    case 'diagram':
      return (doc.querySelectorAll('.md-mermaid')[target.index] as HTMLElement | undefined) ?? null;
    case 'cell': {
      const cells = [...doc.querySelectorAll(`tbody td:nth-child(${target.col + 1})`)].filter((c) => (c.textContent ?? '').trim().replace(/^\[|\]$/g, '') === target.text.replace(/^\[|\]$/g, ''));
      const cell = (cells[target.nth] as HTMLElement | undefined) ?? null;
      return (cell?.closest('tr') as HTMLElement | null) ?? cell;
    }
    case 'item': {
      const items = [...doc.querySelectorAll('li')].filter((li) => {
        const t = (li.textContent ?? '').trim();
        return t.startsWith(target.text) && !/[A-Za-z0-9_-]/.test(t.charAt(target.text.length));
      });
      return (items[target.nth] as HTMLElement | undefined) ?? null;
    }
  }
}

export function fallbackOf(target: SpecTarget): string | undefined {
  return target.type === 'heading' ? target.id : target.fallback;
}
