/**
 * The things that only break once morphyn is hosted.
 *
 *   pnpm build:hosted && pnpm hosted
 *
 * Runs the production server under a subpath with a store for finished exports,
 * the way cloud run does, and checks that every url handed to a browser carries
 * the subpath, that a finished export streams instead of declaring its length,
 * and that it can still be downloaded after the process that made it is gone.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { get } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PRESETS, buildTimeline } from '../src/engine/choreograph'
import { demoScenes } from '../src/engine/demo'
import { DEFAULT_FILM, filmSize } from '../src/render/Film'

const BASE = '/morphyn'
let failed = 0

function check(ok: boolean, label: string, detail = ''): void {
  if (!ok) failed++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  (${detail})` : ''}`)
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((done) => probe.close(() => done()))
  return port
}

async function start(env: Record<string, string>): Promise<{ origin: string; child: ChildProcess }> {
  const port = await freePort()
  const child = spawn('node_modules/.bin/tsx', ['server/index.ts'], {
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port), MORPH_SERVER_HOST: '127.0.0.1', MORPH_BASE: BASE, ...env },
    stdio: 'ignore',
  })
  const origin = `http://127.0.0.1:${port}`
  for (let i = 0; i < 80; i++) {
    const up = await fetch(`${origin}/api/health`).then((r) => r.ok, () => false)
    if (up) return { origin, child }
    await new Promise((r) => setTimeout(r, 200))
  }
  child.kill()
  throw new Error('the server did not start')
}

async function stop(child: ChildProcess): Promise<void> {
  const gone = new Promise<void>((done) => child.once('exit', () => done()))
  child.kill()
  await gone
}

/** node:http rather than fetch, which hides how the body was framed. */
function download(url: string, cookie: string) {
  return new Promise<{ status: number; length?: string; encoding?: string; bytes: number }>((done, fail) => {
    get(url, { headers: { cookie } }, (res) => {
      let bytes = 0
      res.on('data', (chunk: Buffer) => (bytes += chunk.length))
      res.on('error', fail)
      res.on('end', () =>
        done({
          status: res.statusCode ?? 0,
          length: res.headers['content-length'],
          encoding: res.headers['transfer-encoding'],
          bytes,
        }),
      )
    }).on('error', fail)
  })
}

async function checkPaths(): Promise<void> {
  const publicOrigin = 'https://morphyn.example'
  const { origin, child } = await start({
    FIGMA_CLIENT_ID: 'stub-client-id',
    FIGMA_CLIENT_SECRET: 'stub-client-secret',
    SESSION_SECRET: 'stub-session-secret-that-is-long-enough-for-scrypt',
    PUBLIC_ORIGIN: publicOrigin,
    CLARITY_PROJECT_ID: 'stubclarity',
  })
  try {
    const home = await (await fetch(`${origin}${BASE}`)).text()
    const studio = await (await fetch(`${origin}${BASE}/studio`)).text()
    const render = await (await fetch(`${origin}${BASE}/render`)).text()
    check(home.includes(`rel="canonical" href="${publicOrigin}${BASE}"`), 'landing canonical is the public address')
    check(studio.includes(`rel="canonical" href="${publicOrigin}${BASE}/studio"`), 'studio canonical is the public address')
    check(home.includes(`property="og:image" content="${publicOrigin}${BASE}/og.png"`), 'share image is the public address')
    check(home.includes('stubclarity') && studio.includes('stubclarity'), 'analytics on landing and studio')
    check(!render.includes('stubclarity'), 'no analytics on the render page')

    const local = [...home.matchAll(/(?:src|href)="([./][^"]*)"/g)].map((m) => m[1])
    check(local.length > 0 && local.every((path) => path.startsWith(`${BASE}/`)), 'page assets carry the subpath', local.join(' '))
    for (const path of local) {
      const res = await fetch(`${origin}${path}`)
      check(res.ok && !res.headers.get('content-type')?.includes('text/html'), `serves ${path}`)
    }

    const begin = await fetch(`${origin}${BASE}/api/auth/figma/start?returnTo=${BASE}/studio`, { redirect: 'manual' })
    const callback = new URL(begin.headers.get('location') ?? 'http://none').searchParams.get('redirect_uri')
    check(callback === `${publicOrigin}${BASE}/api/auth/figma/callback`, 'figma callback carries the subpath', callback ?? 'none')
    const cookie = begin.headers.getSetCookie()[0] ?? ''
    check(cookie.includes(`Path=${BASE};`), 'cookies stay inside the subpath')

    const denied = await fetch(`${origin}${BASE}/api/auth/figma/callback?error=access_denied`, { redirect: 'manual' })
    check(denied.headers.get('location') === `${BASE}/studio?figma=access_denied`, 'a cancelled sign-in lands in the studio')

    const missing = await fetch(`${origin}${BASE}/api/nope`)
    check(missing.status === 404, 'an unknown api route is still a 404')
  } finally {
    await stop(child)
  }
}

async function checkExport(): Promise<void> {
  const store = mkdtempSync(join(tmpdir(), 'morphyn-store-'))
  // Oauth off, so an export needs no figma account to run.
  const env = { FIGMA_CLIENT_ID: '', FIGMA_CLIENT_SECRET: '', PUBLIC_ORIGIN: '', MORPH_EXPORT_STORE: store }
  let server = await start(env)
  try {
    const { before, after } = demoScenes()
    const motion = PRESETS.soft.config
    // Widescreen 4k prores: the largest file the studio makes in ordinary use.
    const film = { ...DEFAULT_FILM, format: '16:9' as const, resolution: 2160 }
    const { duration } = buildTimeline(before, after, motion)
    const begun = await fetch(`${server.origin}${BASE}/api/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payload: { before, after, motion, film }, fps: 60, motionBlur: 1, ...filmSize(film), durationMs: duration, container: 'prores', name: 'hosted' }),
    })
    const cookie = begun.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
    const { job, error } = (await begun.json()) as { job: { id: string }; error?: string }
    if (!begun.ok) throw new Error(error)

    let state: { status: string; bytes?: number; error?: string }
    do {
      await new Promise((r) => setTimeout(r, 500))
      const poll = await fetch(`${server.origin}${BASE}/api/export/${job.id}`, { headers: { cookie } })
      state = ((await poll.json()) as { job: typeof state }).job
    } while (!['done', 'error', 'cancelled'].includes(state.status))
    check(state.status === 'done', 'widescreen 4k prores renders', state.error)

    const size = `${((state.bytes ?? 0) / 1048576).toFixed(1)} MiB`
    check((state.bytes ?? 0) > 32 * 1048576, 'and is larger than the 32 MiB response cap', size)

    const first = await download(`${server.origin}${BASE}/api/file/${job.id}`, cookie)
    check(first.bytes === state.bytes, 'downloads whole')
    check(!first.length && first.encoding === 'chunked', 'streams without declaring a length')

    await stop(server.child)
    server = await start(env)
    const again = await download(`${server.origin}${BASE}/api/file/${job.id}`, cookie)
    check(again.bytes === state.bytes, 'still downloads after a restart', String(again.status))
    const stranger = await download(`${server.origin}${BASE}/api/file/${job.id}`, `morph_export_owner=${'0'.repeat(64)}`)
    check(stranger.status === 404, 'someone else cannot download it')
    check(readdirSync(store).length === 2, 'the store holds the file and its record')
  } finally {
    await stop(server.child)
    rmSync(store, { recursive: true, force: true })
  }
}

// Separate servers on separate ports, so neither waits on the other.
// Settled rather than all: a throw in one must not exit before the other has
// stopped its server and removed its store.
for (const result of await Promise.allSettled([checkPaths(), checkExport()])) {
  if (result.status === 'rejected') check(false, 'ran to the end', String(result.reason))
}
console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
