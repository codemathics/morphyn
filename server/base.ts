/**
 * The public path this server is mounted under.
 *
 * Hosted at codemathics.design/morphyn, every request arrives as /morphyn/...
 * and every url handed back to a browser has to carry that prefix. Routing
 * inside the server stays written as if it owned the root: the prefix comes off
 * once on the way in (stripBase) and goes on wherever a path leaves (withBase).
 *
 * MORPH_BASE is the same variable vite reads for its `base`, so the build and
 * the process that serves it cannot disagree as long as both see one value.
 */

function normalize(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/^\/+|\/+$/g, '')
  return trimmed ? `/${trimmed}` : ''
}

let cached: string | null = null

/** `/morphyn`, or an empty string at the root. Never slash-terminated. */
export function basePath(): string {
  // Read late: a local .env is loaded after this module is evaluated.
  cached ??= normalize(process.env.MORPH_BASE)
  return cached
}

/** A path as the browser has to ask for it. */
export function withBase(path: string): string {
  if (path === '/') return basePath() || '/'
  return `${basePath()}${path}`
}

/**
 * A request target as the router knows it. Unprefixed targets pass through, so
 * a host's own health check can keep asking for /api/health.
 */
export function stripBase(target: string): string {
  const base = basePath()
  if (!base || !target.startsWith(base)) return target
  const rest = target.slice(base.length)
  if (rest === '') return '/'
  if (rest.startsWith('?')) return `/${rest}`
  // /morphyn-notes shares the letters, not the path.
  return rest.startsWith('/') ? rest : target
}
