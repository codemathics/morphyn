/**
 * Production static serving: the built SPA, including /render.
 *
 * Dev keeps two processes (Vite on 5300, this API on 5310). After `pnpm build`
 * a host runs one process, and Playwright loads /render on that same origin
 * instead of needing Vite. API routes are matched first in server/index.ts so
 * /api is never swallowed by the fallback.
 */

import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basePath } from './base'

const DIST = resolve(process.cwd(), 'dist')

const MIME: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

export function servesStatic(): boolean {
  const flag = process.env.MORPH_SERVE_STATIC
  if (flag === '0' || flag === 'false') return false
  if (flag === '1' || flag === 'true') return true
  return process.env.NODE_ENV === 'production'
}

/**
 * Port this process listens on.
 *
 * Dev ignores PORT: Vite tooling injects it for the web server, and both
 * processes binding the same number is how the API proxy used to fail. A
 * production host (Cloud Run, Railway) injects PORT for the one process that now
 * serves both the API and the SPA, so that value is honored only here.
 */
export function listenPort(): number {
  if (servesStatic()) {
    return Number(process.env.MORPH_SERVER_PORT ?? process.env.PORT ?? 5310)
  }
  return Number(process.env.MORPH_SERVER_PORT ?? 5310)
}

/** Loopback locally; a container has to bind every interface to be reachable. */
export function listenHost(): string {
  if (process.env.MORPH_SERVER_HOST) return process.env.MORPH_SERVER_HOST
  return servesStatic() ? '0.0.0.0' : '127.0.0.1'
}

export function distDir(): string {
  return DIST
}

function insideDist(abs: string): boolean {
  const root = resolve(DIST)
  const target = resolve(abs)
  return target === root || target.startsWith(root + sep)
}

/**
 * Names that must never be served, even if they somehow landed under dist/.
 * .env is the one that matters: a copy-paste into the build context must not
 * become a URL.
 */
function forbidden(abs: string): boolean {
  return resolve(abs)
    .split(sep)
    .some((part) => part === '.env' || part.startsWith('.env.') || part === '.git')
}

/** Live address, base path included, for absolute og/twitter urls. Crawlers ignore relative image hrefs. */
function publicOrigin(): string {
  const origin = process.env.PUBLIC_ORIGIN
  if (!origin) return 'https://codemathics.design/morphyn'
  return `${origin.replace(/\/$/, '')}${basePath()}`
}

function isStudioPath(pathname: string): boolean {
  return pathname === '/studio' || pathname.startsWith('/studio/')
}

function setMeta(
  html: string,
  kind: 'property' | 'name',
  key: string,
  value: string,
): string {
  const re = new RegExp(`<meta\\s+${kind}="${key}"\\s+content="[^"]*"\\s*/>`, 'i')
  return html.replace(re, `<meta ${kind}="${key}" content="${value}" />`)
}

/**
 * Point social tags at this host and this route. `/` and `/studio` share the
 * same og image; the title and canonical url follow the page.
 */
function applySocialMeta(html: string, pathname: string): string {
  const origin = publicOrigin()
  const studio = isStudioPath(pathname)
  const page = studio ? `${origin}/studio` : basePath() ? origin : `${origin}/`
  const title = studio ? 'morphyn studio' : 'morphyn'
  const image = `${origin}/og.png`
  let next = html
  next = next.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
  next = next.replace(/<link rel="canonical" href="[^"]*"\s*\/>/, `<link rel="canonical" href="${page}" />`)
  next = setMeta(next, 'property', 'og:title', title)
  next = setMeta(next, 'property', 'og:url', page)
  next = setMeta(next, 'property', 'og:image', image)
  next = setMeta(next, 'name', 'twitter:title', title)
  next = setMeta(next, 'name', 'twitter:image', image)
  return applyClarity(next, pathname)
}

function isRenderPath(pathname: string): boolean {
  return pathname === '/render' || pathname.startsWith('/render/')
}

/**
 * Microsoft Clarity tag. Injected at request time from CLARITY_PROJECT_ID
 * so setting it on the host is enough. Never on /render: that route is the exporter's
 * film, and recordings of it would be noise.
 */
function applyClarity(html: string, pathname: string): string {
  const id = process.env.CLARITY_PROJECT_ID?.trim()
  if (!id || !/^[a-z0-9]+$/i.test(id)) return html
  if (isRenderPath(pathname)) return html
  if (html.includes('www.clarity.ms/tag/')) return html
  const snippet = `<script>
(function(){
  var host = location.hostname;
  if (host === 'localhost' || host === '127.0.0.1') return;
  var i = ${JSON.stringify(id)};
  (function(c,l,a,r,i,t,y){
    c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
    t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
    y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
  })(window, document, "clarity", "script", i);
})();
</script>`
  return html.replace('</head>', `${snippet}\n  </head>`)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/**
 * Serve a file from dist/, or index.html for client routes (/studio, /render).
 * Returns false when static serving is off so the API 404 path stays unchanged.
 */
export function handleStatic(url: URL, req: IncomingMessage, res: ServerResponse): boolean {
  if (!servesStatic()) return false
  if (req.method !== 'GET' && req.method !== 'HEAD') return false

  let pathname: string
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    sendJson(res, 400, { error: 'That path could not be read.' })
    return true
  }
  if (pathname.includes('\0')) {
    sendJson(res, 400, { error: 'That path could not be read.' })
    return true
  }

  const candidate = resolve(DIST, pathname.replace(/^\/+/, ''))
  if (!insideDist(candidate) || forbidden(candidate) || forbidden(pathname)) {
    sendJson(res, 404, { error: 'Not found.' })
    return true
  }

  let file = candidate
  if (existsSync(file) && statSync(file).isDirectory()) {
    file = resolve(file, 'index.html')
  }

  if (!existsSync(file) || !statSync(file).isFile()) {
    file = resolve(DIST, 'index.html')
    if (!existsSync(file) || !statSync(file).isFile()) {
      sendJson(res, 503, { error: 'The app has not been built. Run pnpm build.' })
      return true
    }
  }

  if (forbidden(file) || !insideDist(file)) {
    sendJson(res, 404, { error: 'Not found.' })
    return true
  }

  const ext = extname(file).toLowerCase()
  const type = MIME[ext] ?? 'application/octet-stream'
  const hashedAsset = file.startsWith(resolve(DIST, 'assets') + sep)

  if (ext === '.html') {
    const html = applySocialMeta(readFileSync(file, 'utf8'), pathname)
    const body = Buffer.from(html)
    res.writeHead(200, {
      'content-type': type,
      'content-length': body.length,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-cache',
    })
    if (req.method !== 'HEAD') res.end(body)
    else res.end()
    return true
  }

  const stat = statSync(file)
  res.writeHead(200, {
    'content-type': type,
    'content-length': stat.size,
    'x-content-type-options': 'nosniff',
    'cache-control': hashedAsset
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=3600',
  })
  if (req.method === 'HEAD') {
    res.end()
    return true
  }
  createReadStream(file).pipe(res)
  return true
}
