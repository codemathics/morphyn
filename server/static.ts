/**
 * Production static serving: the built SPA, including /render.
 *
 * Dev keeps two processes (Vite on 5300, this API on 5310). After `pnpm build`
 * a host runs one process, and Playwright loads /render on that same origin
 * instead of needing Vite. API routes are matched first in server/index.ts so
 * /api is never swallowed by the fallback.
 */

import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'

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
 * production host (Fly, Railway) injects PORT for the one process that now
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
  const stat = statSync(file)
  res.writeHead(200, {
    'content-type': type,
    'content-length': stat.size,
    'x-content-type-options': 'nosniff',
    'cache-control':
      ext === '.html'
        ? 'no-cache'
        : hashedAsset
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
