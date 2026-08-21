/**
 * Figma OAuth round trip, driven against a local stub provider.
 *
 *   pnpm oauth
 *
 * The authorize leg can be read off the redirect URL, but the exchange leg
 * cannot be proved by inspection: it is a POST to Figma with a client secret, a
 * code and a PKCE verifier, and until a Figma app exists there is nothing to
 * point it at. This stands up a provider that behaves like Figma's documented
 * one, points the server at it with FIGMA_OAUTH_BASE / FIGMA_API_BASE, and
 * walks the whole flow: start, consent, callback, sealed session, an
 * authenticated API call.
 *
 * The stub is strict on purpose. It verifies the client secret, the PKCE
 * challenge, the redirect URI and single use of the code, so a pass means the
 * server sent all of them correctly rather than that the stub was lenient.
 *
 * Nothing here touches a real credential. Every token below is literally
 * prefixed "stub-".
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, createCipheriv, randomBytes, scryptSync } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createSocketServer, type AddressInfo } from 'node:net'

/* Obviously-fake credentials. The stub is the only thing that accepts them. */
const CLIENT_ID = 'stub-client-id'
const CLIENT_SECRET = 'stub-client-secret'
const SESSION_SECRET = 'stub-session-secret-that-is-long-enough-for-scrypt'

const DEFAULT_SCOPES = 'file_content:read,current_user:read'

/** A frame link in the bare "<fileKey>:<nodeId>" form parseFigmaUrl accepts. */
const STUB_FRAME = 'stubfilekey123:1-2'

const results: { ok: boolean; label: string; detail: string }[] = []

function check(ok: boolean, label: string, detail: string): boolean {
  results.push({ ok, label, detail })
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}`)
  if (detail) console.log(`       ${detail}`)
  return ok
}

/* ------------------------------------------------------------------- stub */

type TokenBehavior =
  | 'ok'
  | 'invalid_grant'
  | 'server_error'
  | 'no_access_token'
  | 'hang'

interface IssuedCode {
  challenge: string
  redirectUri: string
  scope: string
  used: boolean
}

interface Stub {
  origin: string
  behavior: TokenBehavior
  authorizeParams: URLSearchParams[]
  tokenForms: URLSearchParams[]
  tokenAuthHeaders: string[]
  meRequests: { authorization: string; figmaToken: string }[]
  fileRequests: { path: string; authorization: string; figmaToken: string }[]
  close: () => Promise<void>
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

function s256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

/** A node tree small enough to read but shaped like Figma's. */
function stubNodeTree() {
  return {
    name: 'Stub file',
    nodes: {
      '1:2': {
        document: {
          id: '1:2',
          name: 'Stub frame',
          type: 'FRAME',
          absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 300 },
          fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }],
          children: [
            {
              id: '1:3',
              name: 'Block',
              type: 'RECTANGLE',
              absoluteBoundingBox: { x: 20, y: 20, width: 120, height: 48 },
              fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1, a: 1 } }],
            },
          ],
        },
      },
    },
  }
}

async function startStub(): Promise<Stub> {
  const issued = new Map<string, IssuedCode>()
  const held: ServerResponse[] = []

  const stub: Stub = {
    origin: '',
    behavior: 'ok',
    authorizeParams: [],
    tokenForms: [],
    tokenAuthHeaders: [],
    meRequests: [],
    fileRequests: [],
    close: async () => {},
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch((err) => {
      send(res, 500, { error: String(err) })
    })
  })

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', stub.origin || 'http://127.0.0.1')
    const bearer = String(req.headers.authorization ?? '')
    const patHeader = String(req.headers['x-figma-token'] ?? '')

    if (url.pathname === '/oauth') {
      stub.authorizeParams.push(url.searchParams)
      const params = url.searchParams

      if (params.get('client_id') !== CLIENT_ID) {
        return send(res, 400, { error: 'invalid_client' })
      }
      // Figma's consent screen would not enforce PKCE, but rejecting a missing
      // challenge here is what turns "PKCE is sent" into something the run
      // proves rather than something the reader has to take on trust.
      const challenge = params.get('code_challenge')
      if (!challenge || params.get('code_challenge_method') !== 'S256') {
        return send(res, 400, { error: 'invalid_request', message: 'missing S256 PKCE challenge' })
      }
      const redirectUri = params.get('redirect_uri')
      if (!redirectUri) return send(res, 400, { error: 'invalid_request' })

      const code = `stub-code-${randomBytes(8).toString('hex')}`
      issued.set(code, {
        challenge,
        redirectUri,
        scope: params.get('scope') ?? '',
        used: false,
      })

      const back = new URL(redirectUri)
      back.searchParams.set('code', code)
      back.searchParams.set('state', params.get('state') ?? '')
      res.writeHead(302, { location: back.toString() })
      res.end()
      return
    }

    if (url.pathname === '/v1/oauth/token' || url.pathname === '/v1/oauth/refresh') {
      stub.tokenAuthHeaders.push(bearer)

      if (stub.behavior === 'hang') {
        // Held open with no reply so the server's own 20s timeout is what ends
        // the request. Destroying the socket instead would exercise the
        // unreachable path, which has its own scenario.
        held.push(res)
        return
      }

      const form = await readForm(req)
      stub.tokenForms.push(form)

      const expected = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
      if (bearer !== expected) {
        return send(res, 401, { error: 'invalid_client', message: 'bad client credentials' })
      }

      if (stub.behavior === 'server_error') {
        return send(res, 500, { error: 'internal', message: 'stub is pretending to fall over' })
      }
      if (stub.behavior === 'invalid_grant') {
        return send(res, 400, { error: 'invalid_grant', message: 'authorization code is not valid' })
      }
      if (stub.behavior === 'no_access_token') {
        // A 200 with nothing usable in it. The interesting case: status alone
        // would say this succeeded.
        return send(res, 200, { user_id: 'stub-user', expires_in: 3600 })
      }

      if (url.pathname === '/v1/oauth/refresh') {
        return send(res, 200, {
          access_token: `stub-access-${randomBytes(6).toString('hex')}`,
          expires_in: 3600,
        })
      }

      const code = form.get('code') ?? ''
      const record = issued.get(code)
      if (!record || record.used) {
        return send(res, 400, {
          error: 'invalid_grant',
          message: record ? 'authorization code already redeemed' : 'unknown authorization code',
        })
      }
      if (form.get('grant_type') !== 'authorization_code') {
        return send(res, 400, { error: 'unsupported_grant_type' })
      }
      if (form.get('redirect_uri') !== record.redirectUri) {
        return send(res, 400, { error: 'invalid_grant', message: 'redirect_uri does not match' })
      }
      const verifier = form.get('code_verifier') ?? ''
      if (!verifier || s256(verifier) !== record.challenge) {
        return send(res, 400, { error: 'invalid_grant', message: 'PKCE verification failed' })
      }

      record.used = true
      return send(res, 200, {
        // Shaped like Figma's documented response, including the deprecated
        // numeric id. That number is deliberately wider than a double: reading
        // it instead of user_id_string silently rounds the account identity,
        // which is what the scene cache is keyed on.
        user_id_string: '905835519453289327',
        user_id: 905835519453289327,
        token_type: 'bearer',
        access_token: `stub-access-${randomBytes(6).toString('hex')}`,
        refresh_token: `stub-refresh-${randomBytes(6).toString('hex')}`,
        expires_in: 3600,
      })
    }

    if (url.pathname === '/v1/me') {
      stub.meRequests.push({ authorization: bearer, figmaToken: patHeader })
      if (!bearer.startsWith('Bearer stub-access-')) {
        return send(res, 403, { error: 'expected an OAuth bearer token' })
      }
      return send(res, 200, { id: 'stub-user-42', handle: 'Stub Designer', email: 'stub@example.test' })
    }

    if (url.pathname.startsWith('/v1/files/') || url.pathname.startsWith('/v1/images/')) {
      stub.fileRequests.push({ path: url.pathname, authorization: bearer, figmaToken: patHeader })
      // Figma reads a personal access token off X-Figma-Token and an OAuth
      // token off Authorization. Refusing the wrong one is what proves the
      // session credential travels as a bearer.
      if (!bearer.startsWith('Bearer stub-access-')) {
        return send(res, 403, { error: 'expected an OAuth bearer token' })
      }
      if (url.pathname.endsWith('/nodes')) return send(res, 200, stubNodeTree())
      if (url.pathname.endsWith('/images')) return send(res, 200, { meta: { images: {} } })
      return send(res, 200, { images: {} })
    }

    send(res, 404, { error: `stub has no route for ${url.pathname}` })
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  stub.origin = `http://127.0.0.1:${port}`
  stub.close = async () => {
    for (const res of held) res.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return stub
}

/* ---------------------------------------------------------------- harness */

interface App {
  origin: string
  /** What the server was told its public origin is, which is not always reachable. */
  publicOrigin: string
  logs: string[]
  stop: () => Promise<void>
}

async function freePort(): Promise<number> {
  const probe = createSocketServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = (probe.address() as AddressInfo).port
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

async function startApp(env: Record<string, string>, publicOrigin?: string): Promise<App> {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const logs: string[] = []

  const child: ChildProcess = spawn('node_modules/.bin/tsx', ['server/index.ts'], {
    env: {
      ...process.env,
      MORPH_SERVER_PORT: String(port),
      MORPH_SERVER_HOST: '127.0.0.1',
      FIGMA_CLIENT_ID: CLIENT_ID,
      FIGMA_CLIENT_SECRET: CLIENT_SECRET,
      SESSION_SECRET,
      PUBLIC_ORIGIN: publicOrigin ?? origin,
      // Keep this script API-only even if the parent shell is in production.
      MORPH_SERVE_STATIC: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', (d: Buffer) => logs.push(d.toString()))
  child.stderr?.on('data', (d: Buffer) => logs.push(d.toString()))

  const deadline = Date.now() + 20_000
  for (;;) {
    if (Date.now() > deadline) {
      child.kill('SIGKILL')
      throw new Error(`server did not start on ${port}\n${logs.join('')}`)
    }
    try {
      const res = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) })
      if (res.ok) break
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 120))
  }

  return {
    origin,
    publicOrigin: publicOrigin ?? origin,
    logs,
    stop: async () => {
      child.kill('SIGTERM')
      await new Promise((r) => setTimeout(r, 60))
      if (child.exitCode === null) child.kill('SIGKILL')
    },
  }
}

interface Reply {
  status: number
  location: string
  setCookie: string[]
  text: string
  json: any
  headers: Headers
}

async function call(
  url: string,
  init: RequestInit & { cookies?: Record<string, string> } = {},
): Promise<Reply> {
  const { cookies, ...rest } = init
  const headers = new Headers(rest.headers)
  if (cookies && Object.keys(cookies).length) {
    headers.set(
      'cookie',
      Object.entries(cookies)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join('; '),
    )
  }
  const res = await fetch(url, {
    ...rest,
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(40_000),
  })
  const text = await res.text()
  let parsed: any = null
  try {
    parsed = JSON.parse(text)
  } catch {
    /* plenty of these are redirects with no body */
  }
  return {
    status: res.status,
    location: res.headers.get('location') ?? '',
    setCookie: res.headers.getSetCookie(),
    text,
    json: parsed,
    headers: res.headers,
  }
}

/** name -> value, from a Set-Cookie list, dropping cleared cookies. */
function jarFrom(setCookie: string[], into: Record<string, string> = {}): Record<string, string> {
  for (const line of setCookie) {
    const [pair] = line.split(';')
    const eq = pair.indexOf('=')
    const name = pair.slice(0, eq).trim()
    const value = decodeURIComponent(pair.slice(eq + 1).trim())
    if (!value) delete into[name]
    else into[name] = value
  }
  return into
}

function cookieLine(setCookie: string[], name: string): string {
  return setCookie.find((line) => line.startsWith(`${name}=`)) ?? ''
}

/**
 * Seal a cookie the way server/auth.ts does.
 *
 * Two things cannot be produced from outside the server otherwise: a *wrong*
 * PKCE verifier, since the server derives its own, and a session that is
 * already past its expiry, since waiting one out takes an hour. This duplicates
 * the cookie format rather than importing it because the sealing helpers are
 * private, and making them public to suit a test would be the wrong trade.
 */
function seal(value: unknown): string {
  const key = scryptSync(SESSION_SECRET, 'morph-studio/session', 32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

/** Everything the browser does between "Connect Figma" and landing back. */
async function consent(
  app: App,
  returnTo = '/',
): Promise<{ start: Reply; authorize: Reply; code: string; state: string; jar: Record<string, string> }> {
  const start = await call(`${app.origin}/api/auth/figma/start?returnTo=${encodeURIComponent(returnTo)}`)
  const jar = jarFrom(start.setCookie)
  const authorize = await call(start.location)
  const back = new URL(authorize.location)
  return {
    start,
    authorize,
    code: back.searchParams.get('code') ?? '',
    state: back.searchParams.get('state') ?? '',
    jar,
  }
}

function callbackUrl(app: App, code: string, state: string): string {
  const params = new URLSearchParams({ code, state })
  return `${app.origin}/api/auth/figma/callback?${params}`
}

/* -------------------------------------------------------------- scenarios */

async function roundTrip(stub: Stub, scopes: string | null, publicOrigin?: string): Promise<void> {
  const app = await startApp(
    {
      FIGMA_OAUTH_BASE: stub.origin,
      FIGMA_API_BASE: stub.origin,
      ...(scopes ? { FIGMA_OAUTH_SCOPES: scopes } : {}),
    },
    publicOrigin,
  )
  const expectedScopes = scopes ?? DEFAULT_SCOPES

  try {
    const before = await call(`${app.origin}/api/scene`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: STUB_FRAME }),
    })
    check(
      before.status === 401 && before.json?.connect === '/api/auth/figma/start',
      'POST /api/scene refuses an unauthenticated caller',
      `${before.status} ${JSON.stringify(before.json)}`,
    )

    const reference = await call(`${app.origin}/api/reference`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: STUB_FRAME }),
    })
    check(
      reference.status === 401,
      'POST /api/reference refuses an unauthenticated caller',
      `${reference.status} ${JSON.stringify(reference.json)}`,
    )

    const me0 = await call(`${app.origin}/api/auth/me`)
    check(
      me0.status === 200 && me0.json?.mode === 'oauth' && me0.json?.connected === false,
      'GET /api/auth/me reports oauth mode, not connected',
      `${me0.status} ${me0.text}`,
    )

    /* leg 1: the sign-in entry */
    const start = await call(`${app.origin}/api/auth/figma/start?returnTo=%2Fstudio`)
    const authorizeUrl = new URL(start.location)
    const flowCookie = cookieLine(start.setCookie, 'morph_oauth_flow')
    check(
      start.status === 302 && authorizeUrl.origin === stub.origin && authorizeUrl.pathname === '/oauth',
      'GET /api/auth/figma/start redirects to the provider',
      `302 -> ${authorizeUrl.origin}${authorizeUrl.pathname}`,
    )
    check(
      authorizeUrl.searchParams.get('client_id') === CLIENT_ID &&
        authorizeUrl.searchParams.get('redirect_uri') === `${app.publicOrigin}/api/auth/figma/callback` &&
        authorizeUrl.searchParams.get('response_type') === 'code' &&
        authorizeUrl.searchParams.get('code_challenge_method') === 'S256' &&
        (authorizeUrl.searchParams.get('code_challenge') ?? '').length >= 43 &&
        (authorizeUrl.searchParams.get('state') ?? '').length >= 20,
      'authorize URL carries client_id, redirect_uri, state and an S256 challenge',
      `redirect_uri=${authorizeUrl.searchParams.get('redirect_uri')} state=${authorizeUrl.searchParams.get('state')?.slice(0, 8)}...`,
    )
    check(
      authorizeUrl.searchParams.get('scope') === expectedScopes,
      `authorize URL carries the configured scopes (${scopes ? 'FIGMA_OAUTH_SCOPES' : 'default'})`,
      `scope=${authorizeUrl.searchParams.get('scope')} raw=${/scope=([^&]*)/.exec(start.location)?.[1]}`,
    )
    check(
      /HttpOnly/i.test(flowCookie) && /SameSite=Lax/i.test(flowCookie) && /Max-Age=600/.test(flowCookie),
      'flow cookie is HttpOnly, SameSite=Lax, 10 minutes',
      flowCookie,
    )
    const secureExpected = app.publicOrigin.startsWith('https://')
    check(
      /;\s*Secure/i.test(flowCookie) === secureExpected,
      `flow cookie Secure flag matches the origin scheme (${secureExpected ? 'https' : 'http'})`,
      flowCookie,
    )

    /* leg 2: consent, then back through the callback */
    const jar = jarFrom(start.setCookie)
    const authorize = await call(start.location)
    const back = new URL(authorize.location)
    const code = back.searchParams.get('code') ?? ''
    check(
      authorize.status === 302 &&
        back.origin === new URL(app.publicOrigin).origin &&
        back.pathname === '/api/auth/figma/callback' &&
        back.searchParams.get('state') === authorizeUrl.searchParams.get('state'),
      'provider redirects back to the callback with a code and the same state',
      `302 -> ${back.origin}${back.pathname} code=${code.slice(0, 14)}...`,
    )

    const tokenCallsBefore = stub.tokenForms.length
    const callback = await call(callbackUrl(app, code, back.searchParams.get('state') ?? ''), {
      cookies: jar,
    })
    const sessionCookie = cookieLine(callback.setCookie, 'morph_session')
    jarFrom(callback.setCookie, jar)

    check(
      callback.status === 302 && callback.location === '/studio',
      'callback redirects to the returnTo path from the flow cookie',
      `${callback.status} -> ${callback.location} ${callback.text.slice(0, 120)}`,
    )
    check(
      stub.tokenForms.length === tokenCallsBefore + 1,
      'the server actually posted to the token endpoint',
      `token requests: ${stub.tokenForms.length}`,
    )
    const form = stub.tokenForms[stub.tokenForms.length - 1]
    check(
      form?.get('grant_type') === 'authorization_code' &&
        form?.get('code') === code &&
        !!form?.get('code_verifier') &&
        form?.get('redirect_uri') === `${app.publicOrigin}/api/auth/figma/callback`,
      'token request sent grant_type, code, redirect_uri and the PKCE verifier',
      `grant_type=${form?.get('grant_type')} verifier=${form?.get('code_verifier')?.slice(0, 10)}...`,
    )
    check(
      stub.tokenAuthHeaders[stub.tokenAuthHeaders.length - 1]?.startsWith('Basic '),
      'client credentials were sent as HTTP Basic, not in the form body',
      `authorization: Basic ...  form has client_secret: ${form?.has('client_secret')}`,
    )
    check(
      !!sessionCookie &&
        /HttpOnly/i.test(sessionCookie) &&
        /SameSite=Lax/i.test(sessionCookie) &&
        /Max-Age=2592000/.test(sessionCookie) &&
        /;\s*Secure/i.test(sessionCookie) === secureExpected,
      'session cookie is sealed, HttpOnly, SameSite=Lax, 30 days',
      sessionCookie.replace(/morph_session=[^;]+/, 'morph_session=<sealed>'),
    )
    check(
      cookieLine(callback.setCookie, 'morph_oauth_flow').includes('Max-Age=0'),
      'flow cookie is cleared once it has been spent',
      cookieLine(callback.setCookie, 'morph_oauth_flow'),
    )

    /* leg 3: the session is real */
    const me1 = await call(`${app.origin}/api/auth/me`, { cookies: jar })
    check(
      me1.json?.connected === true && me1.json?.user?.handle === 'Stub Designer',
      'GET /api/auth/me reports connected, with the identity from the provider',
      `${me1.status} ${me1.text}`,
    )

    const scene = await call(`${app.origin}/api/scene`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: STUB_FRAME }),
      cookies: jar,
    })
    check(
      scene.status === 200 && scene.json?.scene?.width === 400,
      'POST /api/scene now returns a scene rather than 401',
      `${scene.status} ${scene.json?.scene ? `${scene.json.scene.elements.length} elements` : scene.text.slice(0, 120)}`,
    )
    const fileCall = stub.fileRequests[stub.fileRequests.length - 1]
    check(
      !!fileCall && fileCall.authorization.startsWith('Bearer stub-access-') && !fileCall.figmaToken,
      'the REST client sent the session token as a bearer, with no X-Figma-Token',
      `${fileCall?.path} authorization=Bearer stub-access-...`,
    )

    /* the checks that were true before this work and had better still be */
    const tampered = { ...jar, morph_session: `${jar.morph_session.slice(0, -4)}AAAA` }
    const meTampered = await call(`${app.origin}/api/auth/me`, { cookies: tampered })
    check(
      meTampered.status === 200 && meTampered.json?.connected === false,
      'a tampered session cookie reads as signed out, not as an error',
      `${meTampered.status} ${meTampered.text}`,
    )

    const evil = await call(`${app.origin}/api/auth/figma/start?returnTo=https%3A%2F%2Fevil.example%2Fx`)
    const evilJar = jarFrom(evil.setCookie)
    const evilConsent = await call(evil.location)
    const evilBack = new URL(evilConsent.location)
    const evilCallback = await call(
      callbackUrl(app, evilBack.searchParams.get('code') ?? '', evilBack.searchParams.get('state') ?? ''),
      { cookies: evilJar },
    )
    check(
      evilCallback.status === 302 && evilCallback.location === '/',
      'an off-site returnTo is refused and lands on /',
      `${evilCallback.status} -> ${evilCallback.location}`,
    )

    const cors = await call(`${app.origin}/api/health`, {
      method: 'OPTIONS',
      headers: { origin: app.publicOrigin },
    })
    check(
      cors.headers.get('access-control-allow-origin') === app.publicOrigin &&
        cors.headers.get('access-control-allow-credentials') === 'true',
      'CORS echoes the configured origin and allows credentials, never a wildcard',
      `allow-origin=${cors.headers.get('access-control-allow-origin')} credentials=${cors.headers.get('access-control-allow-credentials')}`,
    )

    const loggedOut = await call(`${app.origin}/api/auth/logout`, { method: 'POST', cookies: jar })
    check(
      loggedOut.status === 200 && cookieLine(loggedOut.setCookie, 'morph_session').includes('Max-Age=0'),
      'logout clears the session cookie',
      cookieLine(loggedOut.setCookie, 'morph_session'),
    )
  } finally {
    await app.stop()
  }
}

/**
 * What happens to a session whose access token has run out.
 *
 * Not part of the sign-in, but the other half of trusting it: a token lasts
 * hours and a session cookie lasts thirty days, so most requests a returning
 * user makes go through this branch rather than through the exchange above.
 */
async function refreshLeg(stub: Stub): Promise<void> {
  const app = await startApp({ FIGMA_OAUTH_BASE: stub.origin, FIGMA_API_BASE: stub.origin })

  try {
    const staleSession = {
      userId: '905835519453289327',
      handle: 'Stub Designer',
      accessToken: 'stub-access-stale',
      refreshToken: 'stub-refresh-live',
      expiresAt: Date.now() - 1000,
    }
    const jar = { morph_session: seal(staleSession) }

    const before = stub.tokenForms.length
    const scene = await call(`${app.origin}/api/scene`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: STUB_FRAME }),
      cookies: jar,
    })
    const refreshForm = stub.tokenForms[stub.tokenForms.length - 1]
    check(
      scene.status === 200,
      'an expired access token is refreshed mid-request rather than bounced',
      `${scene.status} ${scene.json?.scene ? 'scene returned' : scene.text.slice(0, 120)}`,
    )
    check(
      stub.tokenForms.length === before + 1 && refreshForm?.get('refresh_token') === 'stub-refresh-live',
      'the refresh actually went to the provider, carrying the refresh token',
      `refresh_token=${refreshForm?.get('refresh_token')}`,
    )
    check(
      cookieLine(scene.setCookie, 'morph_session').includes('Max-Age=2592000'),
      'the rotated token is written straight back to the session cookie',
      cookieLine(scene.setCookie, 'morph_session').replace(/morph_session=[^;]+/, 'morph_session=<sealed>'),
    )

    stub.behavior = 'invalid_grant'
    const refused = await call(`${app.origin}/api/scene`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: STUB_FRAME }),
      cookies: jar,
    })
    check(
      refused.status === 401 && cookieLine(refused.setCookie, 'morph_session').includes('Max-Age=0'),
      'a refresh the provider refuses ends the session instead of looping on 403s',
      `${refused.status} ${JSON.stringify(refused.json)} ${cookieLine(refused.setCookie, 'morph_session')}`,
    )
  } finally {
    stub.behavior = 'ok'
    await app.stop()
  }
}

/** What the browser and an API client each see when the exchange fails. */
interface FailureRow {
  when: string
  api: string
  browser: string
}

const failures: FailureRow[] = []

async function failure(
  stub: Stub,
  when: string,
  behavior: TokenBehavior,
  run: (app: App) => Promise<{ api: Reply; browser: Reply }>,
  expectStatus: (status: number) => boolean,
  apiBase?: string,
): Promise<void> {
  const app = await startApp({
    FIGMA_OAUTH_BASE: stub.origin,
    FIGMA_API_BASE: apiBase ?? stub.origin,
  })
  stub.behavior = behavior
  const started = Date.now()
  try {
    const { api, browser } = await run(app)
    const message = api.json?.error ?? api.text.slice(0, 160)
    const shown = browser.status === 302 ? new URL(browser.location, 'http://x').searchParams.get('figma_error') : null

    failures.push({
      when,
      api: `${api.status} ${message}`,
      browser: browser.status === 302 ? `302 -> ${browser.location.split('?')[0]} "${shown}"` : `${browser.status} ${browser.text.slice(0, 80)}`,
    })

    check(
      expectStatus(api.status) && typeof message === 'string' && message.length > 12,
      `${when}: API replies with a specific status and a sentence`,
      `${api.status} ${message} (${Date.now() - started}ms)`,
    )
    check(
      browser.status === 302 && !!shown && shown.length > 12,
      `${when}: a browser lands back in the studio with the reason`,
      `${browser.status} -> ${browser.location}`,
    )
  } finally {
    stub.behavior = 'ok'
    await app.stop()
  }
}

/**
 * A clean sign-in driven all the way to the callback, twice: once as an API
 * client and once with a browser's Accept header, because the two are supposed
 * to be answered differently. Each pass needs its own code and flow cookie,
 * since the first pass consumes both.
 */
function bothClients() {
  return async (app: App) => {
    const first = await consent(app)
    const api = await call(callbackUrl(app, first.code, first.state), { cookies: first.jar })

    const second = await consent(app)
    const browser = await call(callbackUrl(app, second.code, second.state), {
      cookies: second.jar,
      headers: { accept: 'text/html,application/xhtml+xml' },
    })
    return { api, browser }
  }
}

/**
 * Prove the stub rejects what it claims to reject.
 *
 * Everything below reads "the server sent X correctly" off the stub accepting
 * it, which is worth nothing if the stub accepts anything. These three are the
 * checks the happy path silently depends on.
 */
async function verifyStub(stub: Stub): Promise<void> {
  const noPkce = await call(`${stub.origin}/oauth?client_id=${CLIENT_ID}&redirect_uri=http://x/cb`)
  check(
    noPkce.status === 400,
    'stub refuses an authorize request with no PKCE challenge',
    `${noPkce.status} ${noPkce.text}`,
  )

  const badSecret = await call(`${stub.origin}/v1/oauth/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${CLIENT_ID}:wrong`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=authorization_code&code=nope',
  })
  check(
    badSecret.status === 401,
    'stub refuses the wrong client secret',
    `${badSecret.status} ${badSecret.text}`,
  )

  const wrongHeader = await call(`${stub.origin}/v1/me`, {
    headers: { 'x-figma-token': 'stub-access-pretend' },
  })
  check(
    wrongHeader.status === 403,
    'stub refuses a personal access token header where a bearer belongs',
    `${wrongHeader.status} ${wrongHeader.text}`,
  )
}

async function main(): Promise<void> {
  const stub = await startStub()
  console.log(`stub figma at ${stub.origin}\n`)

  try {
    console.log('instrument')
    await verifyStub(stub)

    console.log('\nround trip, default scopes (comma separated)')
    await roundTrip(stub, null)

    console.log('\nround trip, FIGMA_OAUTH_SCOPES space separated')
    await roundTrip(stub, 'file_content:read current_user:read')

    console.log('\nround trip, FIGMA_OAUTH_SCOPES comma separated and explicit')
    await roundTrip(stub, 'file_content:read,current_user:read,file_comments:write')

    /*
     * The cookie Secure flag keys off the scheme of PUBLIC_ORIGIN, so it is
     * unobservable in every run above. This one tells the server it is served
     * over https while the test still reaches it on loopback, which is the only
     * way to see that flag without a certificate.
     */
    console.log('\nround trip, https public origin')
    await roundTrip(stub, null, 'https://morph.example.test')

    console.log('\nexpired access token')
    await refreshLeg(stub)

    console.log('\nfailure paths')

    await failure(stub, 'token endpoint returns 400 invalid_grant', 'invalid_grant', bothClients(), (s) => s === 502)
    await failure(stub, 'token endpoint returns 500', 'server_error', bothClients(), (s) => s === 502)
    await failure(stub, 'token response has no access_token', 'no_access_token', bothClients(), (s) => s === 502)

    await failure(
      stub,
      'state does not match the flow cookie',
      'ok',
      async (app) => {
        // Same length as the real nonce, one character different. A shorter
        // string would be caught by the length guard in front of the constant
        // time compare, leaving the compare itself unexercised.
        const tamper = (state: string) => (state[0] === 'A' ? 'B' : 'A') + state.slice(1)
        const a = await consent(app)
        const api = await call(callbackUrl(app, a.code, tamper(a.state)), { cookies: a.jar })
        const b = await consent(app)
        const browser = await call(callbackUrl(app, b.code, tamper(b.state)), {
          cookies: b.jar,
          headers: { accept: 'text/html' },
        })
        return { api, browser }
      },
      (s) => s === 400,
    )

    await failure(
      stub,
      'authorization code replayed',
      'ok',
      async (app) => {
        const drive = async () => {
          const first = await consent(app)
          await call(callbackUrl(app, first.code, first.state), { cookies: first.jar })
          // A replay needs a live flow cookie, so start again and post the
          // spent code against the new nonce. The provider sees a code it has
          // already redeemed, which is the case that matters.
          const again = await consent(app)
          return { code: first.code, state: again.state, jar: again.jar }
        }
        const a = await drive()
        const api = await call(callbackUrl(app, a.code, a.state), { cookies: a.jar })
        const b = await drive()
        const browser = await call(callbackUrl(app, b.code, b.state), {
          cookies: b.jar,
          headers: { accept: 'text/html' },
        })
        return { api, browser }
      },
      (s) => s === 502,
    )

    await failure(
      stub,
      'flow cookie gone, so the verifier is lost',
      'ok',
      async (app) => {
        const a = await consent(app)
        const api = await call(callbackUrl(app, a.code, a.state))
        const b = await consent(app)
        const browser = await call(callbackUrl(app, b.code, b.state), {
          headers: { accept: 'text/html' },
        })
        return { api, browser }
      },
      (s) => s === 400,
    )

    await failure(
      stub,
      'PKCE verifier does not match the challenge',
      'ok',
      async (app) => {
        const drive = async () => {
          const a = await consent(app)
          // The planted cookie keeps the real nonce so the CSRF check passes
          // and the *provider* is the thing that rejects, which is the case
          // this scenario is about.
          const state = a.state
          const planted = seal({ nonce: state, verifier: 'not-the-verifier', returnTo: '/' })
          return { code: a.code, state, jar: { morph_oauth_flow: planted } }
        }
        const a = await drive()
        const api = await call(callbackUrl(app, a.code, a.state), { cookies: a.jar })
        const b = await drive()
        const browser = await call(callbackUrl(app, b.code, b.state), {
          cookies: b.jar,
          headers: { accept: 'text/html' },
        })
        return { api, browser }
      },
      (s) => s === 502,
    )

    const deadPort = await freePort()
    await failure(
      stub,
      'token endpoint unreachable',
      'ok',
      bothClients(),
      (s) => s === 502,
      `http://127.0.0.1:${deadPort}`,
    )

    console.log('  (the timeout case waits out the server\'s own 20s deadline, twice)')
    await failure(stub, 'token endpoint never answers', 'hang', bothClients(), (s) => s === 504)
  } finally {
    await stub.close()
  }

  console.log('\nwhat a failed exchange looks like')
  const width = Math.max(...failures.map((f) => f.when.length))
  for (const row of failures) {
    console.log(`  ${row.when.padEnd(width)}  api: ${row.api}`)
    console.log(`  ${' '.repeat(width)}  web: ${row.browser}`)
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) {
    for (const f of failed) console.log(`  FAIL ${f.label}: ${f.detail}`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error('\n', err?.stack ?? err)
  process.exit(1)
})
