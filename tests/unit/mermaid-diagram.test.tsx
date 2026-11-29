// @vitest-environment jsdom
/**
 * MermaidDiagram must never let a slower, stale render reply (from before the
 * document/theme last changed) clobber a newer one, and a render that never
 * replies must not be left running forever.
 * The sandboxed iframe's own script is not executed under jsdom, so these
 * tests drive the postMessage protocol directly against the real iframe
 * element jsdom creates, exactly as the live sandbox would reply.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createElement } from 'react';
import { MermaidDiagram } from '../../src/renderer/markdown/MermaidDiagram';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function postMessageFromSandbox(iframe: HTMLIFrameElement, data: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data, source: iframe.contentWindow as unknown as Window }));
}

/** Spies on the current iframe's `contentWindow.postMessage` and returns the spy. */
function spyOnIframe(iframe: HTMLIFrameElement) {
  return vi.spyOn(iframe.contentWindow as Window, 'postMessage');
}

function getSentRenderRequests(spy: ReturnType<typeof spyOnIframe>): Array<{ id: string; code: string }> {
  return spy.mock.calls.map(([msg]) => msg as { type?: string; id: string; code: string }).filter((m) => m.type === 'render');
}

describe('MermaidDiagram (render-reply races)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ignores a stale reply from a superseded request after the code changes', async () => {
    await act(async () => {
      root.render(createElement(MermaidDiagram, { code: 'flowchart LR; A-->B', theme: 'codex-ice-dark' }));
    });
    const iframe = container.querySelector('iframe') as HTMLIFrameElement;
    const spy = spyOnIframe(iframe);
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'ready' });
    });
    const firstRequest = getSentRenderRequests(spy).at(-1)!;
    expect(firstRequest.code).toBe('flowchart LR; A-->B');

    // The document changes before the first (slow) render replies.
    await act(async () => {
      root.render(createElement(MermaidDiagram, { code: 'flowchart LR; C-->D', theme: 'codex-ice-dark' }));
    });
    const secondRequest = getSentRenderRequests(spy).at(-1)!;
    expect(secondRequest.id).not.toBe(firstRequest.id);
    expect(secondRequest.code).toBe('flowchart LR; C-->D');

    // The second (current) request replies first...
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'rendered', id: secondRequest.id, height: 120 });
    });
    expect(container.querySelector('.md-mermaid')?.getAttribute('data-status')).toBe('ready');

    // ...then the stale first request's reply finally arrives. It must not
    // revert the already-ready diagram back to loading/error, and must not
    // overwrite the height that belongs to the current diagram.
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'rendered', id: firstRequest.id, height: 9999 });
    });
    expect(container.querySelector('.md-mermaid')?.getAttribute('data-status')).toBe('ready');
    const iframeEl = container.querySelector('iframe') as HTMLIFrameElement;
    expect(iframeEl.style.height).not.toBe('9999px');
  });

  it('a request that never replies times out and discards the stuck iframe without looping retries', async () => {
    await act(async () => {
      root.render(createElement(MermaidDiagram, { code: 'flowchart LR; A-->B', theme: 'codex-ice-dark' }));
    });
    let iframe = container.querySelector('iframe') as HTMLIFrameElement;
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'ready' });
    });

    await act(async () => {
      vi.advanceTimersByTime(8000);
    });
    expect(container.querySelector('.md-mermaid')?.getAttribute('data-status')).toBe('error');
    expect(container.textContent).toContain('タイムアウトしました');

    // The stuck iframe is discarded (new DOM node), not left running...
    const iframeAfterTimeout = container.querySelector('iframe') as HTMLIFrameElement;
    expect(iframeAfterTimeout).not.toBe(iframe);
    iframe = iframeAfterTimeout;
    const idleSpy = spyOnIframe(iframe);

    // ...but the same (already known-bad) input is not silently retried
    // forever: the fresh iframe announcing itself ready must not trigger
    // another render request, and the error stays on screen.
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'ready' });
    });
    expect(getSentRenderRequests(idleSpy)).toHaveLength(0);
    expect(container.querySelector('.md-mermaid')?.getAttribute('data-status')).toBe('error');

    // A genuine new input (the user edited the document) does recover normally.
    await act(async () => {
      root.render(createElement(MermaidDiagram, { code: 'flowchart LR; E-->F', theme: 'codex-ice-dark' }));
    });
    const recoveryRequest = getSentRenderRequests(idleSpy).at(-1)!;
    expect(recoveryRequest.code).toBe('flowchart LR; E-->F');
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'rendered', id: recoveryRequest.id, height: 80 });
    });
    expect(container.querySelector('.md-mermaid')?.getAttribute('data-status')).toBe('ready');
  });
});

describe('MermaidDiagram (React StrictMode: effect setup -> cleanup -> setup)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const strict = (code: string, theme: 'codex-ice-dark' | 'codex-ice-light' = 'codex-ice-dark') =>
    createElement(StrictMode, null, createElement(MermaidDiagram, { code, theme }));

  it('still sends the first render request and reaches ready when ready arrives after the StrictMode re-setup', async () => {
    await act(async () => {
      root.render(strict('flowchart LR; A-->B'));
    });
    const iframe = container.querySelector('iframe') as HTMLIFrameElement;
    const spy = spyOnIframe(iframe);
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'ready' });
    });
    const requests = getSentRenderRequests(spy);
    expect(requests.length).toBeGreaterThan(0);
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'rendered', id: requests.at(-1)!.id, height: 90 });
    });
    expect(container.querySelector('.md-mermaid')?.getAttribute('data-status')).toBe('ready');
  });

  it('StrictMode setup still times out, discards the iframe and does not retry the same input', async () => {
    await act(async () => {
      root.render(strict('flowchart LR; A-->B'));
    });
    const iframe = container.querySelector('iframe') as HTMLIFrameElement;
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'ready' });
    });
    await act(async () => {
      vi.advanceTimersByTime(8000);
    });
    expect(container.querySelector('.md-mermaid')?.getAttribute('data-status')).toBe('error');
    const fresh = container.querySelector('iframe') as HTMLIFrameElement;
    expect(fresh).not.toBe(iframe);
    const spy = spyOnIframe(fresh);
    await act(async () => {
      postMessageFromSandbox(fresh, { type: 'ready' });
    });
    expect(getSentRenderRequests(spy)).toHaveLength(0);
    expect(container.querySelector('.md-mermaid')?.getAttribute('data-status')).toBe('error');

    // New input after the failure recovers, also under StrictMode.
    await act(async () => {
      root.render(strict('flowchart LR; C-->D'));
    });
    const recovery = getSentRenderRequests(spy).at(-1)!;
    expect(recovery.code).toBe('flowchart LR; C-->D');
    await act(async () => {
      postMessageFromSandbox(fresh, { type: 'rendered', id: recovery.id, height: 70 });
    });
    expect(container.querySelector('.md-mermaid')?.getAttribute('data-status')).toBe('ready');
  });

  it('StrictMode: theme switches and a stale reply do not clobber the latest request', async () => {
    await act(async () => {
      root.render(strict('flowchart LR; A-->B', 'codex-ice-dark'));
    });
    const iframe = container.querySelector('iframe') as HTMLIFrameElement;
    const spy = spyOnIframe(iframe);
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'ready' });
    });
    const first = getSentRenderRequests(spy).at(-1)!;
    await act(async () => {
      root.render(strict('flowchart LR; A-->B', 'codex-ice-light'));
    });
    const second = getSentRenderRequests(spy).at(-1)!;
    expect(second.id).not.toBe(first.id);
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'rendered', id: second.id, height: 100 });
    });
    await act(async () => {
      postMessageFromSandbox(iframe, { type: 'rendered', id: first.id, height: 9999 });
    });
    expect((container.querySelector('iframe') as HTMLIFrameElement).style.height).toBe('100px');
  });
});
