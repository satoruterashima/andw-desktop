/** ANDW mark: an open document whose fold forms an "A" — drawn in SVG, theme-aware via currentColor/tokens. */
export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="1.5" y="1.5" width="21" height="21" rx="6.5" className="logo-mark-bg" />
      <path d="M7.2 17.2 12 6.6l4.8 10.6" className="logo-mark-stroke" />
      <path d="M9.3 13.1h5.4" className="logo-mark-stroke" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="wordmark">
      <LogoMark />
      <span className="wordmark-text">ANDW</span>
    </span>
  );
}
