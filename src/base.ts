/**
 * Paths that still resolve when the app is hosted under a subpath.
 *
 * Vite sets import.meta.env.BASE_URL from `base` (slash-terminated). Local
 * dev leaves it as `/`, so these helpers are identity there.
 */

export const BASE = import.meta.env.BASE_URL

export function asset(path: string): string {
  return `${BASE}${path.replace(/^\//, '')}`
}

/** App route. `appPath('/studio')` stays `/studio` locally. */
export function appPath(path: string): string {
  const base = BASE.replace(/\/$/, '')
  const rest = path.startsWith('/') ? path : `/${path}`
  if (rest === '/') return base || '/'
  return `${base}${rest}`
}

export function routeOf(pathname: string): 'render' | 'studio' | 'landing' {
  const base = BASE.replace(/\/$/, '')
  const sliced =
    base && (pathname === base || pathname.startsWith(`${base}/`))
      ? pathname.slice(base.length)
      : pathname
  const norm = sliced.replace(/\/$/, '') || '/'
  if (norm === '/render') return 'render'
  if (norm === '/studio') return 'studio'
  return 'landing'
}
