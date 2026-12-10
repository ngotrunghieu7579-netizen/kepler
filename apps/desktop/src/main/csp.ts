/**
 * The renderer's content security policy. Strict when packaged; in development it also
 * lets Vite's dev server do hot reload (an inline refresh preamble and a websocket).
 *
 * `meta` is the policy for the page's `<meta>` tag: Chromium ignores `frame-ancestors` there and
 * logs an error, so only the header form carries it.
 */
export function contentSecurityPolicy({
  dev,
  meta = false,
}: {
  dev: boolean;
  meta?: boolean;
}): string {
  return [
    "default-src 'self'",
    dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
    // React and CSS Modules set inline style attributes.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    // The space (three.js) hands decoded textures over as blob URLs and runs its loaders'
    // workers from blobs. WebGL itself needs no source. Surfaces are plain WebP: a KTX2
    // transcoder would need run-time code generation, which this policy refuses (Agreed 2026-12-04).
    "img-src 'self' data: blob:",
    dev ? "connect-src 'self' ws: http://localhost:*" : "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    ...(meta ? [] : ["frame-ancestors 'none'"]),
  ].join("; ");
}
