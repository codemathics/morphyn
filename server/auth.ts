/**
 * Figma OAuth 2.0 and session handling.
 *
 * The studio used to authenticate as *one* person: a personal access token read
 * off disk. That works for a tool you run yourself and cannot work for a hosted
 * app, where each visitor has to reach their own files and nobody else's.
 *
 * Sessions are sealed into an encrypted cookie rather than a server-side store.
 * The whole session is one small object, so there is nothing a database would
 * add here except a dependency and a restart that logs everyone out — and it
 * lets the API run as more than one stateless instance from day one.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { withBase } from './base'

/**
 * Verbatim from Figma's OAuth documentation: consent is served from the www
 * host, the exchange from the API host.
 *
 * Both are overridable only so the exchange leg can be driven against the local
 * stub provider in scripts/oauth-roundtrip.ts, which is the only way to prove
 * this code path before a Figma app exists to authorize against. Unset, which
 * is every real deployment, these resolve to Figma's own URLs.
 */
const OAUTH_BASE = trimSlashes(process.env.FIGMA_OAUTH_BASE ?? 'https://www.figma.com')
const API_BASE = trimSlashes(process.env.FIGMA_API_BASE ?? 'https://api.figma.com')

const AUTHORIZE_URL = `${OAUTH_BASE}/oauth`
const TOKEN_URL = `${API_BASE}/v1/oauth/token`
const REFRESH_URL = `${API_BASE}/v1/oauth/refresh`

/**
 * `file_content:read` covers the node tree and the image/SVG renders;
 * `current_user:read` is only used to put a name on the session.
 *
 * Sent comma-separated, the way Figma's own example prints it. Their docs now
 * state the authorize endpoint takes "a space-separated or comma-separated
 * list", so the RFC 6749 reading is accepted too and the earlier ambiguity is
 * settled. The override stays because only the consent screen can prove which
 * scopes an app is actually approved for, and a wrong set should be a config
 * change rather than a redeploy. Whatever is set goes into the authorize URL
 * verbatim, so a space-separated value arrives percent-encoded as `+`.
 */
const SCOPES = process.env.FIGMA_OAUTH_SCOPES ?? 'file_content:read,current_user:read'

function trimSlashes(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

const SESSION_COOKIE = 'morph_session'
const FLOW_COOKIE = 'morph_oauth_flow'
const SESSION_MAX_AGE = 30 * 24 * 60 * 60

/** Refresh this far ahead of expiry so a call never races the deadline. */
const REFRESH_MARGIN_MS = 60_000

/** Carries an HTTP status so a bad callback reports 400, not 500. */
export class AuthError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
    this.name = 'AuthError'
  }
}

export interface Session {
  /** Figma user id. */
  userId: string
  handle: string
  email?: string
  accessToken: string
  refreshToken: string
  /** Epoch ms. */
  expiresAt: number
}

interface FlowState {
  nonce: string
  verifier: string
  /** Where to send the browser once the exchange succeeds. */
  returnTo: string
}

export interface OAuthConfig {
  clientId: string
  clientSecret: string
  /** Public origin of the app, e.g. https://morph.studio. */
  origin: string
}

/**
 * OAuth is optional so the local workflow keeps working unchanged. When it is
 * not configured the server falls back to the personal access token.
 */
export function oauthConfig(): OAuthConfig | null {
  const clientId = process.env.FIGMA_CLIENT_ID?.trim()
  const clientSecret = process.env.FIGMA_CLIENT_SECRET?.trim()
  const origin = process.env.PUBLIC_ORIGIN?.trim()
  if (!clientId || !clientSecret || !origin) return null
  return { clientId, clientSecret, origin: origin.replace(/\/+$/, '') }
}

export function redirectUri(config: OAuthConfig): string {
  return `${config.origin}${withBase('/api/auth/figma/callback')}`
}

/* ------------------------------------------------------------------ crypto */

let cachedKey: Buffer | null = null

function sessionKey(): Buffer {
  if (cachedKey) return cachedKey
  const secret = process.env.SESSION_SECRET?.trim()
  if (!secret || secret.length < 32) {
    throw new Error(
      'SESSION_SECRET must be set to at least 32 characters before OAuth sessions can be issued.',
    )
  }
  // A fixed salt is fine here: the secret is already high-entropy and this is a
  // key derivation, not password storage. It only has to be stable across
  // instances so a cookie sealed by one is readable by another.
  cachedKey = scryptSync(secret, 'morph-studio/session', 32)
  return cachedKey
}

/** iv | tag | ciphertext, base64url. */
function seal(value: unknown): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', sessionKey(), iv)
  const body = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

function unseal<T>(token: string): T | null {
  try {
    const raw = Buffer.from(token, 'base64url')
    if (raw.length < 29) return null
    const decipher = createDecipheriv('aes-256-gcm', sessionKey(), raw.subarray(0, 12))
    decipher.setAuthTag(raw.subarray(12, 28))
    const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()])
    return JSON.parse(body.toString('utf8')) as T
  } catch {
    // A tampered, truncated or stale-key cookie is indistinguishable from no
    // cookie as far as the caller is concerned.
    return null
  }
}

/* ----------------------------------------------------------------- cookies */

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim())
  }
  return out
}

/**
 * Shared with the export owner cookie so both get the same flags, including the
 * Secure bit, which has to key off the deployment's own scheme rather than being
 * hardcoded either way.
 */
export function setCookie(
  res: ServerResponse,
  name: string,
  value: string,
  maxAgeSeconds: number,
): void {
  const secure = (process.env.PUBLIC_ORIGIN ?? '').startsWith('https://')
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    // Scoped to the app: on a shared domain the rest of the site has no
    // business receiving a sealed figma session.
    `Path=${withBase('/')}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ]
  if (secure) parts.push('Secure')

  const existing = res.getHeader('set-cookie')
  const list = Array.isArray(existing) ? existing : existing ? [String(existing)] : []
  res.setHeader('set-cookie', [...list, parts.join('; ')])
}

export function clearSession(res: ServerResponse): void {
  setCookie(res, SESSION_COOKIE, '', 0)
}

export function readSession(req: IncomingMessage): Session | null {
  const raw = parseCookies(req.headers.cookie)[SESSION_COOKIE]
  if (!raw) return null
  return unseal<Session>(raw)
}

export function writeSession(res: ServerResponse, session: Session): void {
  setCookie(res, SESSION_COOKIE, seal(session), SESSION_MAX_AGE)
}

/* ------------------------------------------------------------------- flows */

/**
 * Begin the authorization leg.
 *
 * PKCE is not required for a confidential client, but it costs one hash and
 * removes the class of attack where an intercepted `code` is redeemable on its
 * own. The verifier rides in a short-lived sealed cookie alongside the CSRF
 * nonce, so no server-side store is needed for the round trip either.
 */
export function beginAuth(
  res: ServerResponse,
  config: OAuthConfig,
  returnTo: string,
): string {
  const nonce = randomBytes(16).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')

  const flow: FlowState = { nonce, verifier, returnTo: safeReturnTo(returnTo) }
  setCookie(res, FLOW_COOKIE, seal(flow), 600)

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri(config),
    scope: SCOPES,
    state: nonce,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  return `${AUTHORIZE_URL}?${params}`
}

/**
 * An open redirect here would let a crafted link bounce a freshly authenticated
 * user off to someone else's site, so only same-site paths are honoured.
 */
function safeReturnTo(value: string): string {
  if (!value.startsWith('/') || value.startsWith('//')) return withBase('/')
  return value
}

function basicAuth(config: OAuthConfig): string {
  const raw = `${config.clientId}:${config.clientSecret}`
  return `Basic ${Buffer.from(raw).toString('base64')}`
}

interface TokenResponse {
  /**
   * Figma ids are numeric-looking but wider than a double, so the numeric
   * `user_id` they also return is documented as deprecated and arrives here
   * already rounded by JSON.parse. Only the string form is safe to key on.
   */
  user_id_string?: string
  user_id?: string | number
  access_token?: string
  refresh_token?: string
  expires_in?: number
  error?: string
  message?: string
}

async function postForm(
  url: string,
  config: OAuthConfig,
  body: Record<string, string>,
): Promise<TokenResponse> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: basicAuth(config),
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(20_000),
    })
  } catch (err) {
    /*
     * Reachability failures do not arrive as an HTTP status, so without this
     * they escape as a plain Error and the route handler reports 500 with the
     * body "fetch failed", which reads as a bug in the studio rather than as
     * Figma being unreachable, and which the caller cannot act on.
     *
     * AbortSignal.timeout raises a TimeoutError; older runtimes and outer
     * aborts raise AbortError, so both count as "took too long".
     */
    const name = err instanceof Error ? err.name : ''
    const timedOut = name === 'TimeoutError' || name === 'AbortError'
    throw new AuthError(
      timedOut
        ? 'Figma did not answer the sign-in request within 20s. Try connecting again.'
        : 'Could not reach Figma to finish signing in. Check your connection and try again.',
      timedOut ? 504 : 502,
    )
  }

  const text = await res.text()
  let parsed: TokenResponse = {}
  try {
    parsed = JSON.parse(text) as TokenResponse
  } catch {
    /* handled below — a non-JSON body is always an error here */
  }

  if (!res.ok) {
    const detail = parsed.message ?? parsed.error ?? text.slice(0, 200)
    throw new AuthError(
      `Figma rejected the authorization (${res.status})${detail ? `: ${detail}` : ''}`,
      502,
    )
  }

  if (!parsed.access_token) {
    // Kept apart from the rejection above, which used to swallow this case and
    // report "Figma rejected the authorization (200)", a sentence that tells
    // the reader the opposite of what happened. It also meant an unrecognized
    // 200 body was echoed to the user verbatim.
    throw new AuthError('Figma accepted the sign-in but returned no access token.', 502)
  }

  return parsed
}

/**
 * Complete the callback leg: verify the CSRF nonce, redeem the code, and put a
 * name on the session. Returns the path the browser should land on.
 */
export async function completeAuth(
  req: IncomingMessage,
  res: ServerResponse,
  config: OAuthConfig,
  code: string,
  state: string,
): Promise<string> {
  const raw = parseCookies(req.headers.cookie)[FLOW_COOKIE]
  const flow = raw ? unseal<FlowState>(raw) : null
  setCookie(res, FLOW_COOKIE, '', 0)

  if (!flow) {
    throw new AuthError('That sign-in link has expired. Start again from the studio.')
  }
  const a = Buffer.from(flow.nonce)
  const b = Buffer.from(state)
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new AuthError('Sign-in state did not match. Start again from the studio.')
  }

  const token = await postForm(TOKEN_URL, config, {
    redirect_uri: redirectUri(config),
    code,
    grant_type: 'authorization_code',
    code_verifier: flow.verifier,
  })

  const session: Session = {
    userId: token.user_id_string ?? String(token.user_id ?? ''),
    handle: '',
    accessToken: token.access_token!,
    refreshToken: token.refresh_token ?? '',
    expiresAt: Date.now() + (token.expires_in ?? 3600) * 1000,
  }

  // Identity is cosmetic: a failure here should not cost the user their session.
  const me = await fetchMe(session.accessToken).catch(() => null)
  if (me) {
    session.userId = me.id || session.userId
    session.handle = me.handle
    session.email = me.email
  }

  writeSession(res, session)
  return flow.returnTo
}

export async function fetchMe(
  accessToken: string,
): Promise<{ id: string; handle: string; email?: string } | null> {
  const res = await fetch(`${API_BASE}/v1/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) return null
  const body = (await res.json()) as { id?: string; handle?: string; email?: string }
  return { id: String(body.id ?? ''), handle: body.handle ?? '', email: body.email }
}

/* --------------------------------------------------------- request binding */

/**
 * Figma takes OAuth bearer tokens and personal access tokens on *different*
 * headers, so callers need the kind, not just the string.
 */
export interface FigmaAuth {
  kind: 'oauth' | 'pat'
  token: string
  /**
   * Stable per-user handle for cache scoping. Never the token itself, which
   * rotates on refresh and would throw away a warm cache every hour.
   */
  identity: string
}

/**
 * The credential this request should use.
 *
 * An OAuth session wins. Refreshing is transparent: the caller never sees an
 * expired token, and the rotated one is written straight back to the cookie.
 * With OAuth unconfigured this returns null and the caller falls back to the
 * personal access token, which is what keeps `pnpm dev` working as before.
 */
export async function authFor(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<FigmaAuth | null> {
  const config = oauthConfig()
  if (!config) return null

  let session = readSession(req)
  if (!session) return null

  if (Date.now() > session.expiresAt - REFRESH_MARGIN_MS) {
    if (!session.refreshToken) {
      clearSession(res)
      return null
    }
    try {
      const next = await postForm(REFRESH_URL, config, { refresh_token: session.refreshToken })
      session = {
        ...session,
        accessToken: next.access_token!,
        // Figma may or may not rotate the refresh token; keep the old one if not.
        refreshToken: next.refresh_token ?? session.refreshToken,
        expiresAt: Date.now() + (next.expires_in ?? 3600) * 1000,
      }
      writeSession(res, session)
    } catch {
      // A refresh that fails is a session that is over. Clearing the cookie
      // turns it into a clean "connect Figma" rather than a wall of 403s.
      clearSession(res)
      return null
    }
  }

  return { kind: 'oauth', token: session.accessToken, identity: `figma:${session.userId}` }
}
