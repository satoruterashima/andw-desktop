/**
 * Raster image support (docs/10_SECURITY_PRIVACY.md — 画像). SVG is excluded:
 * it can carry <script>/event-handler payloads and would need its own
 * sanitizer, which the viewer does not implement.
 */
export const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export function imageMimeForExt(ext: string): string | undefined {
  return IMAGE_MIME_BY_EXT[ext.toLowerCase()];
}
