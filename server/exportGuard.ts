/**
 * Everything that stands between an HTTP request and the renderer.
 *
 * A render is the most expensive thing this server does and the only thing that
 * drives a real browser at a URL, so the request that starts one is resolved and
 * checked here in full. server/export.ts trusts what comes out of this file and
 * validates nothing itself, which is only safe because this is the one place an
 * ExportRequest is constructed.
 */

import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { oauthConfig, parseCookies, readSession, setCookie } from './auth'
import { CONTAINERS, LIMITS, type Container, type ExportRequest } from './export'
import { listenPort, servesStatic } from './static'

/* -------------------------------------------------------------------- origin */

const WEB_PORT = Number(process.env.MORPH_WEB_PORT ?? 5300)

function parseOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    // Only these two have a meaningful origin. Anything else, file: and data:
    // included, parses to the string "null" and would compare equal to itself.
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

function isLoopback(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1'
  )
}

/**
 * Where the render page is served from.
 *
 * Decided by the server, never read off a request. This string is navigated to
 * in a real headless Chromium and every frame of the result is screenshotted
 * into a file the caller can download, so a caller who could set it would have
 * read access to anything this machine can reach: cloud instance metadata, an
 * internal admin service, any intranet host, delivered back as video.
 *
 * MORPH_RENDER_ORIGIN overrides the navigation target. Unset, production
 * (same process serves the SPA) uses loopback on this server's port. Dev
 * uses the public origin when OAuth is configured, otherwise Vite's port.
 */
export function renderOrigin(): string {
  const configured = process.env.MORPH_RENDER_ORIGIN?.trim()
  const fromEnv = configured ? parseOrigin(configured) : null
  if (fromEnv) return fromEnv

  // Same-process production: Chromium talks to this server on loopback rather
  // than hairpinning through the public hostname (HTTPS, DNS, the edge).
  if (servesStatic()) {
    return `http://127.0.0.1:${listenPort()}`
  }

  const published = oauthConfig()?.origin
  const parsed = published ? parseOrigin(published) : null
  if (parsed) return parsed
  // 127.0.0.1 literally rather than localhost: localhost resolves to ::1 first
  // on macOS and the dev server binds IPv4 only, so the name would cost every
  // navigation a failed connection first.
  return `http://127.0.0.1:${WEB_PORT}`
}

/**
 * The origins this server considers its own.
 *
 * Membership is tested on parsed origins. A prefix test would accept
 * http://localhost.evil.example for "http://localhost", which is a real and
 * cheap way to defeat this kind of check.
 */
export function ownOrigins(): string[] {
  const own = new Set<string>([renderOrigin()])

  // The browser's Origin is the public hostname. Playwright's navigation is
  // loopback when this process also serves the SPA. Both have to count as us.
  const published = oauthConfig()?.origin
  const publishedOrigin = published ? parseOrigin(published) : null
  if (publishedOrigin) own.add(publishedOrigin)

  if (!oauthConfig()) {
    const url = new URL(renderOrigin())
    if (isLoopback(url.hostname)) {
      // localhost, 127.0.0.1 and [::1] are the same server in local mode, and
      // which one appears in window.location.origin is the browser's choice,
      // not the app's. All three have to be acceptable or the studio cannot
      // start an export it is plainly entitled to start.
      const port = url.port ? `:${url.port}` : ''
      for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
        own.add(`${url.protocol}//${host}${port}`)
      }
    }
  }

  return [...own]
}

export function isOwnOrigin(value: string): boolean {
  const parsed = parseOrigin(value)
  return !!parsed && ownOrigins().includes(parsed)
}

/**
 * Whether a browser request came from somewhere allowed to spend this server's
 * resources.
 *
 * A request with no Origin header is not from a browser: the smoke test and curl
 * send none, and there is nothing for this check to protect them from. What it
 * stops is a page on the open web posting to a studio running on a visitor's own
 * machine, which costs that visitor a Chromium and an ffmpeg per click.
 */
export function requestOriginOk(req: IncomingMessage): boolean {
  const header = req.headers.origin
  if (!header) return true

  const parsed = parseOrigin(header)
  if (!parsed) return false
  if (oauthConfig()) return isOwnOrigin(parsed)

  /*
   * Local mode accepts any loopback origin rather than only the dev origin.
   * Which port the app is served from is a dev server detail that changes, and
   * refusing an export the user did ask for is the worse failure here. Anything
   * that is not loopback cannot be this machine's own studio.
   */
  const host = new URL(parsed).hostname
  return isLoopback(host)
}

/* ------------------------------------------------------------------ identity */

const OWNER_COOKIE = 'morph_export_owner'
const OWNER_MAX_AGE = 30 * 24 * 60 * 60

/** 64 hex characters, which is the only shape this server ever mints. */
const OWNER_TOKEN = /^[0-9a-f]{64}$/

function localToken(req: IncomingMessage): string | null {
  const raw = parseCookies(req.headers.cookie)[OWNER_COOKIE]
  return raw && OWNER_TOKEN.test(raw) ? raw : null
}

/**
 * Who to attribute a render to, minting an identity if the caller has none.
 *
 * Deliberately *not* requireAuth, and this is the whole reason this function
 * exists. requireAuth returns a *Figma credential*, and with OAuth unconfigured
 * that means a personal access token on disk. An export reads nothing from
 * Figma: the scenes arrive inside the request, and the demo clip involves Figma
 * not at all. Gating on requireAuth would refuse an export that never touches
 * Figma, on a machine with no token, which is not a security property, it is a
 * broken feature. What a render needs is an identity to attribute cost to and to
 * bind the result to.
 *
 * Hosted, an identity is the signed-in session, so export requires a sign-in:
 * watching is free, spending server resources needs a name. Local, there is no
 * session concept and the server is single tenant on loopback, so an opaque
 * per-browser token is minted on first use. That token is a capability rather
 * than a claim about who anyone is, which is all an ownership check needs.
 *
 * Returns null only in hosted mode with no session, which the caller answers
 * with a 401 and a link to connect.
 */
export function claimOwner(req: IncomingMessage, res: ServerResponse): string | null {
  if (oauthConfig()) {
    const session = readSession(req)
    return session ? `figma:${session.userId}` : null
  }

  const existing = localToken(req)
  if (existing) return `local:${existing}`

  const minted = randomBytes(32).toString('hex')
  // HttpOnly: no part of the app reads this, and a token the page can read is a
  // token an injected script can post somewhere.
  setCookie(res, OWNER_COOKIE, minted, OWNER_MAX_AGE)
  return `local:${minted}`
}

/**
 * The caller's identity, without minting one.
 *
 * Reading, cancelling and downloading all go through this: a caller who arrives
 * without an identity has one that matches no job, rather than being handed a
 * fresh one that would match nothing either but would look like a sign-in.
 */
export function currentOwner(req: IncomingMessage): string | null {
  if (oauthConfig()) {
    const session = readSession(req)
    return session ? `figma:${session.userId}` : null
  }
  const token = localToken(req)
  return token ? `local:${token}` : null
}

/* ---------------------------------------------------------------- validation */

export type Validation =
  | { ok: true; req: ExportRequest; notes: string[] }
  | { ok: false; status: number; error: string }

/**
 * Coerce one dial into range.
 *
 * Out of range clamps rather than fails, because the studio can add a preset
 * faster than this file can learn about it and a slightly smaller render is a
 * better answer than a refusal. Not a number at all does fail: that is a caller
 * sending something else entirely, and quietly substituting a default would
 * render the wrong video and report success.
 */
function clamp(
  value: unknown,
  range: { min: number; max: number },
  label: string,
  notes: string[],
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const rounded = Math.round(value)
  const bounded = Math.min(range.max, Math.max(range.min, rounded))
  if (bounded !== rounded) {
    notes.push(`${label} was adjusted to ${bounded}. The supported range is ${range.min} to ${range.max}.`)
  }
  return bounded
}

function bad(status: number, error: string): Validation {
  return { ok: false, status, error }
}

/**
 * Turn a request body into an ExportRequest, or into a reason it was refused.
 *
 * The route used to cast the body and hand it straight to the renderer, so every
 * field in here was whatever the caller typed.
 */
export function validateExport(body: unknown): Validation {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return bad(400, 'Send the export settings as a JSON object.')
  }
  const raw = body as Record<string, unknown>

  if (typeof raw.payload !== 'object' || raw.payload === null) {
    return bad(400, 'That export was missing the scenes to render.')
  }

  /*
   * The container reached a filename unchecked, so a value like
   * "../../../../tmp/x" escaped the exports directory and ffmpeg wrote wherever
   * that resolved. It is an enum, so it is checked as one.
   */
  const container = raw.container
  if (typeof container !== 'string' || !(CONTAINERS as readonly string[]).includes(container)) {
    return bad(400, `Choose a format: ${CONTAINERS.join(', ')}.`)
  }

  /*
   * A caller may still send an origin, and it is checked rather than ignored: a
   * value that is not this server's own means either an attempt to point the
   * renderer somewhere else or a client that has drifted, and both are worth
   * saying out loud. What it is never used for is the navigation, which always
   * goes to the origin the server resolved for itself.
   */
  if (raw.origin !== undefined && (typeof raw.origin !== 'string' || !isOwnOrigin(raw.origin))) {
    return bad(400, 'That render origin is not one this server serves.')
  }

  const notes: string[] = []
  const width = clamp(raw.width, LIMITS.width, 'Width', notes)
  const height = clamp(raw.height, LIMITS.height, 'Height', notes)
  const fps = clamp(raw.fps, LIMITS.fps, 'Frame rate', notes)
  const motionBlur = clamp(raw.motionBlur, LIMITS.motionBlur, 'Motion blur', notes)
  const durationMs = clamp(raw.durationMs, LIMITS.durationMs, 'Duration', notes)

  if (
    width === null ||
    height === null ||
    fps === null ||
    motionBlur === null ||
    durationMs === null
  ) {
    return bad(400, 'Width, height, frame rate, motion blur and duration all have to be numbers.')
  }

  /*
   * Frames is the product of three dials, so each one being in range does not
   * make the total reasonable. This one refuses instead of clamping: the only
   * ways to clamp it are to shorten the clip or to change its timing, and both
   * would return a video that is not the one that was asked for.
   */
  const frames = Math.max(1, Math.round((durationMs / 1000) * fps * motionBlur))
  if (frames > LIMITS.frames) {
    return bad(
      400,
      `That export would need ${frames} frames, past the limit of ${LIMITS.frames}. Shorten the clip, or lower the frame rate or motion blur.`,
    )
  }

  if (raw.name !== undefined && typeof raw.name !== 'string') {
    return bad(400, 'The export name has to be text.')
  }

  return {
    ok: true,
    notes,
    req: {
      payload: raw.payload,
      width,
      height,
      fps,
      motionBlur,
      durationMs,
      container: container as Container,
      name: raw.name as string | undefined,
      origin: renderOrigin(),
    },
  }
}
