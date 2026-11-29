/**
 * Renders a Mermaid code block through a sandboxed, opaque-origin iframe
 * (`sandbox="allow-scripts"`, no `allow-same-origin`) so Mermaid's own DOM
 * manipulation and generated <style> never touch the main app document
 * (docs/14_ADR.md ADR-019). Only a pixel height crosses back via postMessage;
 * the rendered SVG itself never enters this window's DOM.
 *
 * Each render request gets a fresh id (`generation` + a per-effect sequence),
 * and only a reply carrying the exact current id is ever applied. Without
 * this, switching the document or theme again before a render settles could
 * let a slower, stale reply overwrite what the newer request already showed
 *.
 */
import { useEffect, useRef, useState } from 'react';
import { Maximize2, ShieldAlert, Workflow, ZoomIn, ZoomOut } from 'lucide-react';
import { THEME_SCHEME, type ResolvedTheme } from '../../shared/settings';
import { MERMAID_VARS } from '../../shared/mermaid-theme';

let counter = 0;

type Status = 'loading' | 'ready' | 'error';

export function MermaidDiagram({ code, theme }: { code: string; theme: ResolvedTheme }) {
  const idRef = useRef(`md${(counter += 1)}`);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const readyRef = useRef(false);
  const seqRef = useRef(0);
  // Set ONLY when a request for this exact {code, theme} timed out. It is
  // deliberately not "the last thing requested": React StrictMode (dev) runs
  // effect setup -> cleanup -> setup with identical props, and that second
  // setup must still arm a request, otherwise the first one is lost with its
  // cleaned-up listener/timer and the diagram stays on "loading" forever.
  const failedRef = useRef<{ code: string; theme: ResolvedTheme } | null>(null);
  const activeIdRef = useRef('');
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [height, setHeight] = useState(1);
  const [errorMessage, setErrorMessage] = useState('');
  const mermaidTheme = THEME_SCHEME[theme];

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const knownBad = failedRef.current !== null && failedRef.current.code === code && failedRef.current.theme === theme;
    let settled = true;
    let timeout: number | undefined;

    const arm = () => {
      failedRef.current = null;
      setStatus('loading');
      settled = false;
      seqRef.current += 1;
      const requestId = `${idRef.current}-g${generation}-r${seqRef.current}`;
      activeIdRef.current = requestId;
      const send = () => {
        if (!iframe.contentWindow) return;
        iframe.contentWindow.postMessage({ type: 'render', id: requestId, code, theme: mermaidTheme, vars: MERMAID_VARS[theme] }, '*');
      };
      // Mermaid parsing can hang on pathological input, and `mermaid.render()`
      // cannot be cancelled from the outside — so on timeout we also discard
      // the whole iframe (bumping `generation` changes its key, unmounting
      // the stuck one) instead of only flipping the UI to an error state
      // while a runaway render keeps burning CPU in the background. The next
      // effect run (for the fresh, idle iframe) sees `knownBad` and stays in
      // that terminal error state rather than silently retrying forever.
      timeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        failedRef.current = { code, theme };
        setStatus('error');
        setErrorMessage('図の描画がタイムアウトしました。');
        readyRef.current = false;
        setGeneration((g) => g + 1);
      }, 8000);
      return { requestId, send };
    };

    const current = knownBad ? null : arm();

    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const data = event.data as { type?: string; id?: string; height?: number; message?: string } | null;
      if (!data) return;
      if (data.type === 'ready') {
        readyRef.current = true;
        current?.send();
        return;
      }
      // Fit/zoom/resize updates for the diagram we already drew.
      if (data.type === 'size' && current && data.id === current.requestId) {
        setHeight(Math.max(1, data.height ?? 1));
        return;
      }
      // A reply for any id other than this exact request — typically a
      // slower, now-superseded render from before the document/theme last
      // changed — is ignored outright.
      if (!current || data.id !== current.requestId || settled) return;
      settled = true;
      if (timeout) window.clearTimeout(timeout);
      if (data.type === 'rendered') {
        setHeight(Math.max(1, data.height ?? 1));
        setStatus('ready');
      } else if (data.type === 'error') {
        setStatus('error');
        setErrorMessage(data.message ?? '図を解析できませんでした。');
      }
    };

    window.addEventListener('message', onMessage);
    if (readyRef.current) current?.send();
    return () => {
      window.removeEventListener('message', onMessage);
      if (timeout) window.clearTimeout(timeout);
    };
  }, [code, theme, mermaidTheme, generation]);

  const zoomTo = (mode: 'fit' | 'in' | 'out') => iframeRef.current?.contentWindow?.postMessage({ type: 'zoom', id: activeIdRef.current, mode }, '*');

  return (
    <div className="md-mermaid" data-status={status}>
      {status === 'ready' && (
        <div className="md-mermaid-tools" role="group" aria-label="図の表示">
          <button type="button" onClick={() => zoomTo('out')} aria-label="図を縮小" title="縮小"><ZoomOut aria-hidden="true" /></button>
          <button type="button" onClick={() => zoomTo('in')} aria-label="図を拡大" title="拡大"><ZoomIn aria-hidden="true" /></button>
          <button type="button" onClick={() => zoomTo('fit')} aria-label="図を幅に合わせる" title="幅に合わせる"><Maximize2 aria-hidden="true" /></button>
        </div>
      )}
      {status === 'loading' && (
        <p className="md-mermaid-status" role="status">
          <Workflow aria-hidden="true" />
          図を描画しています…
        </p>
      )}
      {status === 'error' && (
        <div className="state-card tone-warning md-mermaid-error" role="alert">
          <span className="state-icon"><ShieldAlert aria-hidden="true" /></span>
          <p>{errorMessage}</p>
          <details>
            <summary>元のコードを表示</summary>
            <pre tabIndex={0}><code>{code}</code></pre>
          </details>
        </div>
      )}
      {/*
        Never `hidden`/display:none while loading: a display:none ancestor
        suspends the nested iframe's own layout, so Mermaid's internal
        getBBox()/measureText() calls see a zero-size document and produce an
        empty diagram. visibility + a 1px height keep it invisible without
        breaking layout, then it is revealed once rendering is confirmed done.
        The hidden box must keep the iframe at its final width, because the
        diagram is fitted to that width: only the block-direction padding/border
        are dropped (the inline ones, which differ per theme, stay), and
        `overflow: hidden` keeps the 1px-tall box from showing a vertical
        scrollbar. Otherwise the frame changed width at "ready" and the fitted
        diagram over- or under-filled it until the frame's resize re-fit it
        (a short-lived mismatch).
      */}
      <div className="md-mermaid-scroll" style={status === 'ready' ? undefined : { visibility: 'hidden', height: 1, paddingBlock: 0, borderBlockWidth: 0, overflow: 'hidden' }}>
        <iframe
          ref={iframeRef}
          key={`${idRef.current}-g${generation}`}
          className="md-mermaid-frame"
          title="Mermaid図"
          src="./mermaid-sandbox/index.html"
          sandbox="allow-scripts"
          style={{ height }}
        />
      </div>
    </div>
  );
}
