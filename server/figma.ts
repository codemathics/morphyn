/**
 * Figma REST client.
 *
 * Runs server-side only so the personal access token never reaches the bundle.
 */

import type { FigmaAuth } from './auth'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Overridable for the same single reason server/auth.ts is: the OAuth
// round-trip test points every Figma host at a local stub. Unset it is Figma.
const API = (process.env.FIGMA_API_BASE ?? 'https://api.figma.com').trim().replace(/\/+$/, '')

let cachedToken: string | null = null

/**
 * The local fallback credential.
 *
 * Returns null instead of throwing: with OAuth configured this is expected to
 * be absent, and a hosted deployment should say "connect Figma" rather than
 * report a missing file on a server the user has never seen.
 */
export function patAuth(): FigmaAuth | null {
  try {
    return { kind: 'pat', token: figmaToken(), identity: 'pat' }
  } catch {
    return null
  }
}

export function figmaToken(): string {
  if (cachedToken) return cachedToken

  const fromEnv = process.env.FIGMA_TOKEN?.trim()
  if (fromEnv) {
    cachedToken = fromEnv
    return cachedToken
  }

  try {
    const fromFile = readFileSync(join(homedir(), '.figma-token'), 'utf8').trim()
    if (fromFile) {
      cachedToken = fromFile
      return cachedToken
    }
  } catch {
    /* fall through to the error below */
  }

  throw new Error(
    'No Figma token. Set FIGMA_TOKEN or put a personal access token in ~/.figma-token',
  )
}

export interface FigmaTarget {
  fileKey: string
  /** Colon form, e.g. "1:234". */
  nodeId: string
}

/**
 * Accepts the URL shapes Figma actually produces:
 *   figma.com/design/<key>/<slug>?node-id=1-234
 *   figma.com/file/<key>/<slug>?node-id=1%3A234
 *   figma.com/board/<key>/...
 * and a bare "<key>:<nodeId>" for scripted use.
 */
export function parseFigmaUrl(input: string): FigmaTarget {
  const raw = input.trim()
  if (!raw) throw new Error('Empty Figma link')

  const bare = /^([A-Za-z0-9]{10,})[:/]([0-9]+[:-][0-9]+)$/.exec(raw)
  if (bare) return { fileKey: bare[1], nodeId: bare[2].replace('-', ':') }

  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`Not a valid URL: ${raw}`)
  }

  if (!/(^|\.)figma\.com$/.test(url.hostname)) {
    throw new Error(`Not a Figma link: ${url.hostname}`)
  }

  const parts = url.pathname.split('/').filter(Boolean)
  const kindIndex = parts.findIndex((p) => p === 'design' || p === 'file' || p === 'board')
  if (kindIndex === -1 || !parts[kindIndex + 1]) {
    throw new Error('Could not find a file key in that link. Use "Copy link to selection" in Figma.')
  }
  const fileKey = parts[kindIndex + 1]

  const nodeParam = url.searchParams.get('node-id')
  if (!nodeParam) {
    throw new Error(
      'That link has no node-id. In Figma, right-click the frame and choose Copy link to selection.',
    )
  }

  return { fileKey, nodeId: decodeURIComponent(nodeParam).replace('-', ':') }
}

/**
 * A frame's node tree can be enormous once `geometry=paths` expands every
 * vector. Past this we stop rather than spend minutes parsing a payload that
 * would then be too heavy to animate anyway.
 */
const MAX_RESPONSE_BYTES = 120 * 1024 * 1024

/** Figma occasionally just doesn't answer. Without this the request hangs forever. */
const DEFAULT_TIMEOUT_MS = 90_000

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(0)}MB`
}

/**
 * Read a response body with a hard ceiling.
 *
 * Buffering blindly is how this path used to die: an oversized frame would
 * either exhaust the heap or take long enough that the browser gave up, and the
 * only thing the user ever saw was "Failed to fetch".
 */
async function readCapped(res: Response, what: string): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return res.text()

  const chunks: Uint8Array[] = []
  let total = 0

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {})
      throw new Error(
        `That ${what} is over ${megabytes(MAX_RESPONSE_BYTES)} of layer data, which is too large to morph. ` +
          `Link a single frame rather than a page or a whole section.`,
      )
    }
    chunks.push(value)
  }

  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Figma accepts the two credential kinds on different headers: a personal
 * access token on X-Figma-Token, an OAuth token as a bearer. Sending the wrong
 * one reads as an ordinary 403, so the kind travels with the token.
 */
function authHeaders(auth: FigmaAuth): Record<string, string> {
  return auth.kind === 'oauth'
    ? { Authorization: `Bearer ${auth.token}` }
    : { 'X-Figma-Token': auth.token }
}

async function figmaFetch(
  auth: FigmaAuth,
  path: string,
  what = 'request',
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<any> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  let res: Response
  try {
    res = await fetch(`${API}${path}`, {
      headers: authHeaders(auth),
      signal: controller.signal,
    })
  } catch (err) {
    clearTimeout(timer)
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(
        `Figma did not respond within ${Math.round(timeoutMs / 1000)}s. Large frames can take a while, so try a smaller one.`,
      )
    }
    // DNS/socket failures reach here as an opaque "fetch failed".
    throw new Error(
      `Could not reach Figma. Check your network connection. (${err instanceof Error ? err.message : String(err)})`,
    )
  }

  try {
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        auth.kind === 'oauth'
          ? 'Figma denied access. Reconnect your Figma account, or check that you have access to that file.'
          : 'Figma denied access. The token may be expired or lack file_content:read scope, or you may not have access to that file.',
      )
    }
    if (res.status === 404) {
      throw new Error(
        'Figma could not find that file or node. Check the link, and that the file has not been moved or deleted.',
      )
    }
    if (res.status === 429) {
      throw new Error('Figma is rate limiting this token. Wait about a minute and try again.')
    }
    if (res.status >= 500) {
      throw new Error(`Figma is having trouble (${res.status}). This is on their side, so try again shortly.`)
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200)
      throw new Error(`Figma API error ${res.status}${detail ? `: ${detail}` : ''}`)
    }

    const body = await readCapped(res, what)
    try {
      return JSON.parse(body)
    } catch {
      throw new Error('Figma returned a response that could not be parsed as JSON.')
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Full node tree for one frame, including resolved vector path geometry.
 * `geometry=paths` is what makes true vector reconstruction possible instead
 * of falling back to a rasterized export.
 */
export async function fetchNodeTree(auth: FigmaAuth, target: FigmaTarget): Promise<any> {
  const { fileKey, nodeId } = target
  const data = await figmaFetch(
    auth,
    `/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(nodeId)}&geometry=paths`,
    'frame',
  )

  const entry = data?.nodes?.[nodeId]
  if (!entry?.document) {
    const available = Object.keys(data?.nodes ?? {})
    throw new Error(
      `Node ${nodeId} not found in ${fileKey}.` +
        (available.length ? ` Returned: ${available.join(', ')}` : ''),
    )
  }

  return { document: entry.document, name: data.name as string }
}

/** imageRef -> temporary S3 URL, for every image fill used in the file. */
export async function fetchImageFills(auth: FigmaAuth, fileKey: string): Promise<Record<string, string>> {
  try {
    // Image fills are a nice-to-have, so they get a short leash of their own.
    const data = await figmaFetch(auth, `/v1/files/${fileKey}/images`, 'image list', 20_000)
    return (data?.meta?.images ?? {}) as Record<string, string>
  } catch {
    // Image fills are common but not essential; a missing map degrades one
    // element rather than failing the whole scene.
    return {}
  }
}

/**
 * Rendered PNGs for a set of nodes, batched.
 *
 * Figma caps the number of ids per request, so this chunks. Individual chunks
 * are allowed to fail: a missing icon is a degraded node, not a dead scene.
 */
export async function fetchNodeImages(
  auth: FigmaAuth,
  fileKey: string,
  nodeIds: string[],
  options: { format?: 'png' | 'svg'; scale?: number } = {},
): Promise<Record<string, string>> {
  if (!nodeIds.length) return {}

  const { format = 'png', scale = 3 } = options
  const CHUNK = 40
  const out: Record<string, string> = {}

  for (let i = 0; i < nodeIds.length; i += CHUNK) {
    const chunk = nodeIds.slice(i, i + CHUNK)
    try {
      const query =
        format === 'svg'
          ? `format=svg&svg_outline_text=false`
          : `format=png&scale=${scale}`
      const data = await figmaFetch(
        auth,
        `/v1/images/${fileKey}?ids=${encodeURIComponent(chunk.join(','))}&${query}`,
        'node render',
        60_000,
      )
      for (const [id, url] of Object.entries(data?.images ?? {})) {
        if (typeof url === 'string' && url) out[id] = url
      }
    } catch (err) {
      console.warn('[figma] node render chunk failed:', err instanceof Error ? err.message : err)
    }
  }

  return out
}

/**
 * Fetch the actual SVG markup behind Figma's render URLs.
 *
 * The URL alone is not enough. Pointing an <img> at it makes the browser
 * rasterize the SVG at its intrinsic size and then scale that bitmap with the
 * stage transform, which is precisely the hard-edged upscale we are trying to
 * avoid. Inline markup re-rasterizes at final device resolution instead.
 */
export async function fetchSvgMarkup(
  urls: Record<string, string>,
): Promise<Record<string, string>> {
  const entries = Object.entries(urls)
  if (!entries.length) return {}

  const out: Record<string, string> = {}
  const CONCURRENCY = 8

  for (let i = 0; i < entries.length; i += CONCURRENCY) {
    const slice = entries.slice(i, i + CONCURRENCY)
    await Promise.all(
      slice.map(async ([id, url]) => {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(20_000) })
          if (!res.ok) return
          const markup = await res.text()
          if (markup.trim().startsWith('<svg')) out[id] = sanitizeSvg(markup)
        } catch {
          /* one icon failing is a degraded node, not a dead scene */
        }
      }),
    )
  }

  return out
}

/**
 * Strip anything executable before this markup is inlined into the document.
 * Figma's own output contains none of it, but this is third-party content
 * arriving over the network and being injected as HTML.
 */
function sanitizeSvg(markup: string): string {
  return markup
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '')
    // Let the element's box drive the size so the icon morphs with it. The
    // viewBox is kept, which is what makes the geometry resolution-independent.
    .replace(/<svg([^>]*)>/i, (_m, attrs) => {
      const cleaned = String(attrs)
        .replace(/\s(width|height|preserveAspectRatio)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      return `<svg${cleaned} preserveAspectRatio="none">`
    })
}

/** Rendered PNG of a node. Used only as a fidelity reference in the QA overlay. */
export async function fetchNodeRender(
  auth: FigmaAuth,
  fileKey: string,
  nodeId: string,
  scale = 2,
): Promise<string | null> {
  try {
    const data = await figmaFetch(
      auth,
      `/v1/images/${fileKey}?ids=${encodeURIComponent(nodeId)}&format=png&scale=${scale}`,
      'render',
      30_000,
    )
    return (data?.images?.[nodeId] as string) ?? null
  } catch {
    return null
  }
}
