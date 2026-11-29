/**
 * Displays a local, root-bounded raster image fetched through IPC as a
 * `data:` URL. Never fetches network images (docs/10_SECURITY_PRIVACY.md).
 *
 * What is shown is *derived* from the current props, never from "whatever the
 * last fetch left in state": a fetched result is tagged with the exact
 * `rootId` + resolved target it belongs to and is only rendered while that tag
 * matches the current props. So in the very commit where `src`/`docPath`/
 * `rootId` change — before any effect has run — an image that belongs to the
 * previous target (or another root) can never be painted, not even for a frame.
 */
import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { classifyImage, BLOCKED_IMAGE_MESSAGES } from '../../shared/links';

type Fetched = { key: string; outcome: { ok: true; dataUrl: string } | { ok: false; message: string } };

export function ImageView({ src, alt, rootId, docPath }: { src: string; alt: string; rootId: string; docPath: string }) {
  const target = classifyImage(src, docPath);
  const [fetched, setFetched] = useState<Fetched | null>(null);
  const fetchKey = target.kind === 'local' ? `${rootId}\u0000${target.path}` : null;

  useEffect(() => {
    if (target.kind !== 'local' || fetchKey === null) return;
    let alive = true;
    window.andw.readImage(rootId, target.path).then(
      (result) => alive && setFetched({ key: fetchKey, outcome: result.ok ? { ok: true, dataUrl: result.dataUrl } : { ok: false, message: result.message } }),
      () => alive && setFetched({ key: fetchKey, outcome: { ok: false, message: '画像を読み込めませんでした。' } }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchKey]);

  const current = fetchKey !== null && fetched?.key === fetchKey ? fetched.outcome : null;
  if (current?.ok) return <img className="md-image" src={current.dataUrl} alt={alt} loading="lazy" />;

  const label = target.kind === 'blocked' ? BLOCKED_IMAGE_MESSAGES[target.reason] : current ? current.message : '画像を読み込み中…';
  return (
    <span className="md-image-placeholder" role="img" aria-label={`画像: ${alt || '（代替テキストなし）'}`}>
      <ImageOff aria-hidden="true" />
      <span>{alt || '画像'}</span>
      <small>{label}</small>
    </span>
  );
}
