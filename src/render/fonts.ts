/**
 * Font loading and honest reporting.
 *
 * A substituted typeface is the single most visible way a reconstruction can
 * betray itself — metrics shift, lines rewrap, and the whole frame stops being
 * the design. We load what we can from Google Fonts, then actually verify each
 * face resolved and surface the ones that didn't rather than quietly rendering
 * a fallback and calling it exact.
 */

import type { FontRef } from '../engine/types'

const loaded = new Set<string>()

function familyKey(font: FontRef): string {
  return `${font.family}|${font.weight}|${font.italic ? 1 : 0}`
}

/** Faces the browser resolves locally, so we shouldn't fetch a substitute. */
const SYSTEM_FAMILIES = new Set(
  [
    'system-ui',
    'sf pro',
    'sf pro text',
    'sf pro display',
    'sf mono',
    '-apple-system',
    'helvetica',
    'helvetica neue',
    'arial',
    'times new roman',
    'georgia',
    'courier',
    'courier new',
    'menlo',
    'monaco',
  ].map((f) => f.toLowerCase()),
)

/*
 * One request for every family the scene needs.
 *
 * Unavailable families are safe to include: css2 answers 200 and defines the
 * ones it has, ignoring the rest, and only fails outright when *none* of them
 * exist — at which point there was nothing to load anyway. Verified against the
 * live endpoint; the response for a mixed batch is byte-identical to the one
 * for the known families alone.
 */
function googleUrl(fonts: FontRef[]): string | null {
  const families = new Map<string, { weights: Set<number>; italics: Set<number> }>()

  for (const font of fonts) {
    if (SYSTEM_FAMILIES.has(font.family.toLowerCase())) continue
    const entry = families.get(font.family) ?? { weights: new Set(), italics: new Set() }
    if (font.italic) entry.italics.add(font.weight)
    else entry.weights.add(font.weight)
    families.set(font.family, entry)
  }

  if (!families.size) return null

  const params: string[] = []
  for (const [family, { weights, italics }] of families) {
    const name = family.replace(/\s+/g, '+')
    if (italics.size) {
      const pairs = [
        ...[...weights].sort((a, b) => a - b).map((w) => `0,${w}`),
        ...[...italics].sort((a, b) => a - b).map((w) => `1,${w}`),
      ]
      params.push(`family=${name}:ital,wght@${pairs.join(';')}`)
    } else {
      const list = [...weights].sort((a, b) => a - b).join(';')
      params.push(`family=${name}:wght@${list || '400'}`)
    }
  }

  return `https://fonts.googleapis.com/css2?${params.join('&')}&display=block`
}

function injectStylesheet(href: string): Promise<void> {
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLLinkElement>(`link[data-morph-font="${href}"]`)
    if (existing) return resolve()

    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.dataset.morphFont = href
    // A missing font must not block the render; we report it instead.
    link.onload = () => resolve()
    link.onerror = () => resolve()
    document.head.appendChild(link)
  })
}

export interface FontReport {
  requested: number
  missing: FontRef[]
}

/**
 * Load every face a scene needs, then verify. Resolves only once the browser
 * reports the faces ready, so the exporter never captures a frame mid-swap.
 */
export async function loadFonts(fonts: FontRef[]): Promise<FontReport> {
  const pending = fonts.filter((f) => !loaded.has(familyKey(f)))
  const url = googleUrl(pending)
  if (url) await injectStylesheet(url)

  // Explicitly request each face so document.fonts.ready waits for all of them.
  await Promise.all(
    fonts.map(async (font) => {
      const spec = `${font.italic ? 'italic ' : ''}${font.weight} 16px "${font.family}"`
      try {
        await document.fonts.load(spec)
      } catch {
        /* reported below */
      }
    }),
  )

  try {
    await document.fonts.ready
  } catch {
    /* non-fatal */
  }

  const missing: FontRef[] = []
  for (const font of fonts) {
    const spec = `${font.italic ? 'italic ' : ''}${font.weight} 16px "${font.family}"`
    let ok = false
    try {
      ok = document.fonts.check(spec)
    } catch {
      ok = false
    }
    if (ok) loaded.add(familyKey(font))
    else missing.push(font)
  }

  return { requested: fonts.length, missing }
}

export function describeFont(font: FontRef): string {
  return `${font.family} ${font.weight}${font.italic ? ' italic' : ''}`
}
