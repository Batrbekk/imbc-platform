/**
 * P2-05 (QA 02.12.2026): fonts are always separate files of this origin. A small subset (Roboto Greek Extended,
 * 1.6 KB) was inlined as `data:font/woff2`, which `font-src 'self'` of infrastructure/nginx/web.conf blocks; the
 * policy stays as it is. Other assets keep Vite's default limit (`undefined`).
 */
export function assetsInlineLimit(file: string): false | undefined {
  return /\.(?:woff2?|ttf|otf|eot)$/i.test(file) ? false : undefined;
}
