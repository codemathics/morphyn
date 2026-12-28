/**
 * Studio server.
 *
 * Authenticates against Figma, normalizes scenes, and runs the offline
 * renderer. Binds to loopback by default; a deployment sets MORPH_SERVER_HOST
 * to 0.0.0.0 and configures OAuth so each visitor reaches their own files.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, resolve } from 'node:path'
import { pipeline } from 'node:stream'
import { fetchImageFills, fetchNodeImages, fetchNodeRender, fetchNodeTree, fetchSvgMarkup, parseFigmaUrl, patAuth } from './figma'
import {
  AuthError,
  authFor,
  beginAuth,
  clearSession,
  completeAuth,
  oauthConfig,
  readSession,
  type FigmaAuth,
} from './auth'
import { stripBase, withBase } from './base'
import { normalizeScene } from './normalize'
import { cancelExport, getJob, publicJob, startExport } from './export'
import { claimOwner, currentOwner, requestOriginOk, validateExport } from './exportGuard'
import { distDir, handleStatic, listenHost, listenPort, servesStatic } from './static'
import type { Scene } from '../src/engine/types'

/**
 * Load a project-root .env if one exists, without replacing anything already
 * in the process environment. The file is optional: local mode keeps working
 * with no file and no extra dependency, and a shell that already sourced the
 * same keys is left alone.
 */
function loadLocalEnv(): void {
  const path = resolve(process.cwd(), '.env')
  if (!existsSync(path)) return
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    if (process.env[key] !== undefined) continue
    let value = line.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    process.env[key] = value
  }
}

loadLocalEnv()

const PORT = listenPort()

const sceneCache = new Map<string, { scene: Scene; at: number }>()
const CACHE_TTL = 5 * 60 * 1000

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** Carries an HTTP status so a malformed request reports 400, not 500. */
class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'RequestError'
  }
}

/**
 * A scene with hundreds of inlined SVGs is legitimately a few megabytes, so this
 * is generous. It exists because the whole body is buffered in memory before it
 * is parsed, and without a ceiling one request can decide how much memory the
 * server uses.
 */
const MAX_BODY_BYTES = Number(process.env.MORPH_MAX_BODY_BYTES ?? 24 * 1024 * 1024)

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) {
      // Stop reading rather than draining the rest: the sender is either broken
      // or deliberate, and either way the bytes are not wanted.
      req.destroy()
      throw new RequestError('That request was too large to process.', 413)
    }
    chunks.push(chunk as Buffer)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError('That request body was not valid JSON.', 400)
  }
}

async function loadScene(auth: FigmaAuth, url: string, refresh: boolean): Promise<Scene> {
  const target = parseFigmaUrl(url)
  // Scoped by identity: the same frame link resolves differently — or not at
  // all — for an account without access to that file, so a shared cache would
  // hand one user another user's design.
  const key = `${auth.identity}|${target.fileKey}:${target.nodeId}`

  const hit = sceneCache.get(key)
  if (!refresh && hit && Date.now() - hit.at < CACHE_TTL) return hit.scene

  const [{ document }, images] = await Promise.all([
    fetchNodeTree(auth, target),
    fetchImageFills(auth, target.fileKey),
  ])

  const scene = normalizeScene(document, { sceneId: key, images })

  /*
   * Ask Figma to draw what we cannot draw exactly.
   *
   * Vectors go first and as SVG. Rebuilding them from path data via clip-path
   * works, but Chromium clips with harder edges than Figma antialiases with —
   * at icon sizes that difference is the whole read of the shape. SVG keeps the
   * geometry resolution-independent, so it stays crisp at any scale the morph
   * or a 4K export puts it through, which a PNG would not.
   *
   * Icon-font text has no vector form to request, so it takes a high-scale PNG.
   */
  const vectors = scene.elements.filter((el) => el.kind === 'vector')
  const iconText = scene.elements.filter((el) => el.fallbackReason === 'icon-font')

  // A frame can carry hundreds of vectors; past this the round-trips cost more
  // than the fidelity is worth, and the path reconstruction still renders.
  const VECTOR_LIMIT = 240
  const vectorBatch = vectors.slice(0, VECTOR_LIMIT)

  const [svgs, pngs] = await Promise.all([
    fetchNodeImages(auth, target.fileKey, vectorBatch.map((el) => el.id), { format: 'svg' }),
    fetchNodeImages(auth, target.fileKey, iconText.map((el) => el.id), { format: 'png', scale: 3 }),
  ])

  // Pull the markup down so it can be inlined rather than referenced.
  const markup = await fetchSvgMarkup(svgs)

  let exact = 0
  for (const el of vectorBatch) {
    const svg = markup[el.id]
    if (svg) {
      el.vectorSvg = svg
      el.fallbackReason = 'vector'
      exact++
    }
  }
  for (const el of iconText) {
    const url = pngs[el.id]
    if (url) el.imageFallback = url
  }

  if (exact) {
    scene.warnings.push(
      `${exact} vector${exact === 1 ? '' : 's'} drawn from Figma's own SVG for exact edges.`,
    )
  }
  if (vectors.length > VECTOR_LIMIT) {
    scene.warnings.push(
      `${vectors.length - VECTOR_LIMIT} vectors beyond the first ${VECTOR_LIMIT} are rebuilt from path data rather than fetched.`,
    )
  }

  sceneCache.set(key, { scene, at: Date.now() })
  return scene
}

/**
 * The credential for this request, or null once a 401 has been sent.
 *
 * Falls back to the personal access token when OAuth is unconfigured, which is
 * what keeps the local workflow identical to before.
 */
async function requireAuth(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<FigmaAuth | null> {
  const config = oauthConfig()

  /*
   * The personal access token is a *local-only* fallback, and only when OAuth
   * is unconfigured.
   *
   * Falling back to it while OAuth is live would mean a deployment that happens
   * to have a token on disk silently serves every visitor as the server's own
   * Figma identity — handing strangers the file access of whoever deployed it,
   * and reporting success while doing it.
   */
  const auth = config ? await authFor(req, res) : patAuth()
  if (auth) return auth

  json(res, 401, {
    error: oauthConfig()
      ? 'Connect your Figma account to load frames.'
      : 'No Figma credential. Set FIGMA_CLIENT_ID/FIGMA_CLIENT_SECRET/PUBLIC_ORIGIN for OAuth, or put a personal access token in ~/.figma-token.',
    connect: oauthConfig() ? withBase('/api/auth/figma/start') : null,
  })
  return null
}

/**
 * Every message this API sends is written to be read by a person, so the text
 * itself passes through. What must not is an unexpected error that happens to
 * quote a path: the location of the tree and the account the server runs as are
 * not the caller's business, and they arrive in things like filesystem errors
 * without anyone deciding to send them.
 */
function withoutPaths(message: string): string {
  let out = message
  for (const root of [process.cwd(), homedir()]) {
    if (root) out = out.split(root).join('')
  }
  return out
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { location })
  res.end()
}

/**
 * A sign-in that fails arrives here as a full page navigation, so replying with
 * JSON leaves the user parked on an API URL reading `{"error":...}` with no way
 * back into the studio. Browsers are bounced home carrying the reason, which
 * the app renders in the same notice as every other failure; anything that did
 * not ask for HTML, including the round-trip test, still gets the status code
 * and the body.
 */
function failedCallback(req: IncomingMessage, res: ServerResponse, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err)
  if ((req.headers.accept ?? '').includes('text/html')) {
    return redirect(res, `${withBase('/studio')}?figma_error=${encodeURIComponent(message)}`)
  }
  json(res, err instanceof AuthError ? err.status : 500, { error: message })
}

const routes: Record<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>> = {
  'GET /api/health': async (_req, res) => {
    json(res, 200, { ok: true })
  },

  /** Who the browser is connected as, and whether it needs to connect at all. */
  'GET /api/auth/me': async (req, res) => {
    const config = oauthConfig()
    if (!config) {
      // Local mode: the PAT is the identity, and there is nothing to connect.
      return json(res, 200, { mode: 'local', connected: !!patAuth(), user: null })
    }
    const session = readSession(req)
    json(res, 200, {
      mode: 'oauth',
      connected: !!session,
      user: session ? { handle: session.handle, email: session.email } : null,
    })
  },

  'GET /api/auth/figma/start': async (req, res) => {
    const config = oauthConfig()
    if (!config) return json(res, 400, { error: 'Figma OAuth is not configured on this server.' })
    const url = new URL(req.url ?? '/', config.origin)
    redirect(res, beginAuth(res, config, url.searchParams.get('returnTo') ?? withBase('/studio')))
  },

  'GET /api/auth/figma/callback': async (req, res) => {
    const config = oauthConfig()
    if (!config) return json(res, 400, { error: 'Figma OAuth is not configured on this server.' })

    const url = new URL(req.url ?? '/', config.origin)
    const denied = url.searchParams.get('error')
    if (denied) {
      // The user pressed Cancel on Figma's consent screen. That is a choice,
      // not a failure, so it lands back in the studio rather than on an error.
      return redirect(res, `${withBase('/studio')}?figma=${encodeURIComponent(denied)}`)
    }

    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    if (!code || !state) {
      return failedCallback(req, res, new AuthError('Figma callback was missing code or state.'))
    }

    try {
      redirect(res, await completeAuth(req, res, config, code, state))
    } catch (err) {
      failedCallback(req, res, err)
    }
  },

  'POST /api/auth/logout': async (_req, res) => {
    clearSession(res)
    json(res, 200, { ok: true })
  },

  'POST /api/scene': async (req, res) => {
    const auth = await requireAuth(req, res)
    if (!auth) return
    const { url, refresh } = await readBody(req)
    if (typeof url !== 'string' || !url.trim()) {
      return json(res, 400, { error: 'Provide a Figma frame link.' })
    }
    const scene = await loadScene(auth, url, !!refresh)
    json(res, 200, { scene })
  },

  /**
   * Figma's own render of the same node. Used by the QA overlay to diff our
   * reconstruction against ground truth — never used as scene content.
   */
  'POST /api/reference': async (req, res) => {
    const auth = await requireAuth(req, res)
    if (!auth) return
    const { url, scale } = await readBody(req)
    const target = parseFigmaUrl(String(url ?? ''))
    const image = await fetchNodeRender(auth, target.fileKey, target.nodeId, Number(scale) || 2)
    json(res, 200, { image })
  },

  /**
   * Start a render.
   *
   * The only route that spends minutes of CPU, a Chromium and an ffmpeg per
   * call, so unlike the read-only routes it is gated on an identity. See
   * claimOwner in exportGuard for why that gate is deliberately not requireAuth.
   */
  'POST /api/export': async (req, res) => {
    if (!requestOriginOk(req)) {
      return json(res, 403, { error: 'That request did not come from this studio.' })
    }

    const owner = claimOwner(req, res)
    if (!owner) {
      return json(res, 401, {
        error: 'Sign in with Figma to export a video.',
        connect: withBase('/api/auth/figma/start'),
      })
    }

    const parsed = validateExport(await readBody(req))
    if (!parsed.ok) return json(res, parsed.status, { error: parsed.error })

    const started = startExport(parsed.req, owner, parsed.notes)
    if (!started.ok) return json(res, started.status, { error: started.error })

    json(res, 202, { job: publicJob(started.job) })
  },
}

/**
 * One answer for an id that was never issued, an id belonging to someone else,
 * and a render that has not produced a file. Distinguishing them would turn
 * these routes into a way to discover other people's exports.
 */
const NO_SUCH_JOB = 'No export with that id.'

/** Ids are 32 hex characters; the bound stops an absurd path being matched. */
const JOB_ID = '([a-z0-9]{8,64})'

/** Stops an in-flight render. Idempotent: a settled job simply reports false. */
function handleJobCancel(url: URL, req: IncomingMessage, res: ServerResponse): boolean {
  const match = new RegExp(`^/api/export/${JOB_ID}/cancel$`).exec(url.pathname)
  if (!match || req.method !== 'POST') return false

  const outcome = cancelExport(match[1], currentOwner(req))
  if (outcome === 'unknown') {
    json(res, 404, { error: NO_SUCH_JOB })
    return true
  }

  const cancelled = outcome === 'cancelled'
  json(res, cancelled ? 200 : 409, {
    cancelled,
    ...(cancelled ? {} : { error: 'That export has already finished or was never running.' }),
  })
  return true
}

/** Job status is polled rather than streamed; renders are minutes, not hours. */
function handleJobStatus(url: URL, req: IncomingMessage, res: ServerResponse): boolean {
  const match = new RegExp(`^/api/export/${JOB_ID}$`).exec(url.pathname)
  if (!match) return false
  const job = getJob(match[1], currentOwner(req))
  if (!job) json(res, 404, { error: NO_SUCH_JOB })
  else json(res, 200, { job: publicJob(job) })
  return true
}

/** Streams a finished render back to the browser for download or playback. */
function handleFile(url: URL, req: IncomingMessage, res: ServerResponse): boolean {
  const match = new RegExp(`^/api/file/${JOB_ID}$`).exec(url.pathname)
  if (!match) return false

  const job = getJob(match[1], currentOwner(req))
  if (!job?.file || !existsSync(job.file)) {
    json(res, 404, { error: NO_SUCH_JOB })
    return true
  }

  const ext = extname(job.file).slice(1)
  const type =
    ext === 'mp4' ? 'video/mp4'
    : ext === 'webm' ? 'video/webm'
    : ext === 'mov' ? 'video/quicktime'
    : ext === 'gif' ? 'image/gif'
    : 'application/octet-stream'

  /*
   * No content-length, so node sends this chunked. Cloud run refuses any
   * response over 32 MiB that declares its length up front and passes a
   * streamed one of any size, and a 4k prores file is well past that. The
   * studio already prints the size next to the download from job.bytes.
   */
  res.writeHead(200, {
    'content-type': type,
    'content-disposition': `inline; filename="${basename(job.file)}"`,
    // The type above is derived from an extension this server chose, so there is
    // nothing to sniff, and saying so keeps a browser from deciding otherwise.
    'x-content-type-options': 'nosniff',
  })
  // pipeline rather than pipe: a visitor who closes the tab mid-download has to
  // release the file handle, and a failed read has to break the response rather
  // than end it as if the file were complete.
  pipeline(createReadStream(job.file), res, (err) => {
    if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.error('[file]', err)
    }
  })
  return true
}

const server = createServer((req, res) => {
  const url = new URL(stripBase(req.url ?? '/'), `http://localhost:${PORT}`)
  const key = `${req.method} ${url.pathname}`

  // Credentials cannot travel with a wildcard origin, so a configured
  // deployment echoes its own origin and nothing else. Local dev keeps the
  // wildcard, where the Vite proxy makes every call same-origin anyway.
  const origin = oauthConfig()?.origin
  if (origin) {
    res.setHeader('access-control-allow-origin', origin)
    res.setHeader('access-control-allow-credentials', 'true')
    res.setHeader('vary', 'origin')
  } else {
    res.setHeader('access-control-allow-origin', '*')
  }
  res.setHeader('access-control-allow-headers', 'content-type')
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    return res.end()
  }

  if (handleJobCancel(url, req, res)) return
  if (req.method === 'GET' && handleJobStatus(url, req, res)) return
  if (req.method === 'GET' && handleFile(url, req, res)) return

  const handler = routes[key]
  if (handler) {
    handler(req, res).catch((err: unknown) => {
      const raw = err instanceof Error ? err.message : String(err)
      const message = withoutPaths(raw)
      const status =
        err instanceof AuthError || err instanceof RequestError ? err.status : 500
      console.error(`[${key}]`, raw)
      if (res.headersSent) {
        // The client already has a status line; the only honest move left is to
        // drop the socket so it sees a broken response rather than a truncated
        // body it would parse as valid.
        res.destroy()
        return
      }
      json(res, status, { error: message })
    })
    return
  }

  // /api stays JSON even when the SPA fallback is on, so a typo does not
  // return the landing page and look like a successful HTML response.
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return json(res, 404, { error: `No route for ${key}` })
  }

  if (handleStatic(url, req, res)) return

  json(res, 404, { error: `No route for ${key}` })
})

// A studio server that dies mid-request leaves the browser with nothing but a
// bare "Failed to fetch". Log loudly, stay alive, let the request time out with
// a message that says something.
process.on('uncaughtException', (err) => {
  console.error('[uncaught]', err)
})
process.on('unhandledRejection', (reason) => {
  console.error('[unhandled rejection]', reason)
})

// Long Figma reads are legitimate; the defaults would cut them off.
server.requestTimeout = 180_000
server.headersTimeout = 190_000

const HOST = listenHost()

server.listen(PORT, HOST, () => {
  console.log(`morphyn server  http://${HOST}:${PORT}`)
  if (servesStatic()) {
    console.log(`  static: ${distDir()}`)
  }
  console.log(oauthConfig() ? '  auth: Figma OAuth' : '  auth: local personal access token')
})
