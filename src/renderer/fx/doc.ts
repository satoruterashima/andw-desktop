import { richFxOn } from './rich';
import { cancelReveal, revealDocumentText } from './reveal';
import { finishScene, startDocToDoc } from './scenes';

/**
 * Start of a document switch (Rich only, scene B): the pressed row itself turns into the new document panel and its
 * title is prepared to fly into the new heading. Scenes A (dashboard) and C (search) prepare their own hero first, so B yields.
 * Overlay only: the real content is never blocked, dimmed or tinted by it.
 */
export function docLeave(): void {
  cancelReveal(); // a newer switch ends any running text reveal at once (it is never applied to the next document)
  if (!richFxOn()) return;
  startDocToDoc();
}

/** A document has just been shown: the shared title lands (no extra light: the pressed element is the lead, not the glow). */
export function docEnter(): void {
  if (!richFxOn()) return;
  finishScene();
  revealDocumentText(); // title / key headings / first blocks resolve in place; any user operation completes them at once
}
