/**
 * Layer matching — deciding what became what.
 *
 * This is the intelligence of the whole tool. Figma's own Smart Animate matches
 * on layer name alone, which breaks the moment a designer renames something or
 * rebuilds a section from scratch. We score every candidate pair across seven
 * signals so a renamed-but-obviously-the-same card still morphs, and two
 * identically named spacers don't get glued together across the frame.
 */

import { colorDistance } from './color'
import type { Element, Paint, Scene } from './types'

export interface MorphPair {
  from: Element
  to: Element
  /** 0..1, higher is a more confident match. */
  score: number
  /** Distance the element travels, in scene px. Drives stagger ordering. */
  travel: number
}

export interface MatchResult {
  pairs: MorphPair[]
  /** Present in before, gone in after. */
  exits: Element[]
  /** New in after. */
  enters: Element[]
}

/** Below this, a pair is more honestly described as an exit plus an enter. */
const ACCEPT_THRESHOLD = 0.42

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Levenshtein similarity, 0..1, with a cheap length-based early out. */
function textSimilarity(a: string, b: string): number {
  if (a === b) return 1
  if (!a.length || !b.length) return 0

  const maxLen = Math.max(a.length, b.length)
  if (Math.abs(a.length - b.length) / maxLen > 0.7) return 0
  // Long bodies of copy don't need exact distance; the prefix tells us enough.
  const x = a.length > 120 ? a.slice(0, 120) : a
  const y = b.length > 120 ? b.slice(0, 120) : b

  let prev = new Array(y.length + 1)
  let curr = new Array(y.length + 1)
  for (let j = 0; j <= y.length; j++) prev[j] = j

  for (let i = 1; i <= x.length; i++) {
    curr[0] = i
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    const swap = prev
    prev = curr
    curr = swap
  }

  return 1 - prev[y.length] / Math.max(x.length, y.length)
}

function primaryColor(paints: Paint[]) {
  for (const p of paints) {
    if (p.kind === 'solid') return p.color
    if ((p.kind === 'linear' || p.kind === 'radial') && p.stops.length) return p.stops[0].color
  }
  return null
}

function fillSimilarity(a: Element, b: Element): number {
  const ca = primaryColor(a.fills)
  const cb = primaryColor(b.fills)
  if (!ca && !cb) return 0.5 // Both unfilled tells us nothing either way.
  if (!ca || !cb) return 0.2
  // OKLab distances above ~0.4 are "clearly a different colour".
  return Math.max(0, 1 - colorDistance(ca, cb) / 0.4)
}

/** How much of the ancestor chain the two layers share, from the root down. */
function pathSimilarity(a: string[], b: string[]): number {
  const len = Math.min(a.length, b.length)
  if (!len) return a.length === b.length ? 1 : 0
  let shared = 0
  for (let i = 0; i < len; i++) {
    if (normalizeName(a[i]) === normalizeName(b[i])) shared++
    else break
  }
  return shared / Math.max(a.length, b.length)
}

function geometryScore(a: Element, b: Element, diagonal: number) {
  const acx = a.rect.x + a.rect.w / 2
  const acy = a.rect.y + a.rect.h / 2
  const bcx = b.rect.x + b.rect.w / 2
  const bcy = b.rect.y + b.rect.h / 2

  const travel = Math.hypot(bcx - acx, bcy - acy)
  const proximity = Math.max(0, 1 - travel / (diagonal * 0.6))

  const areaA = Math.max(1, a.rect.w * a.rect.h)
  const areaB = Math.max(1, b.rect.w * b.rect.h)
  const areaRatio = Math.min(areaA, areaB) / Math.max(areaA, areaB)

  // Aspect ratio survives resizing better than raw size, so it is a good
  // signal that a card is still the same card at a new width.
  const aspectA = a.rect.w / Math.max(1, a.rect.h)
  const aspectB = b.rect.w / Math.max(1, b.rect.h)
  const aspect = Math.min(aspectA, aspectB) / Math.max(aspectA, aspectB)

  return { proximity, areaRatio, aspect, travel }
}

function scorePair(a: Element, b: Element, diagonal: number, maxZ: number) {
  const sameName = normalizeName(a.name) === normalizeName(b.name)
  const nameScore = sameName ? 1 : textSimilarity(normalizeName(a.name), normalizeName(b.name))
  const path = pathSimilarity(a.path, b.path)
  const geo = geometryScore(a, b, diagonal)
  const fill = fillSimilarity(a, b)
  const zScore = 1 - Math.abs(a.z - b.z) / Math.max(1, maxZ)

  let content = 0.5
  if (a.kind === 'text' && b.kind === 'text') {
    content = textSimilarity(a.text?.characters ?? '', b.text?.characters ?? '')
  } else if (a.kind === 'vector' && b.kind === 'vector') {
    const pa = a.vector?.fillPaths.map((p) => p.d).join('') ?? ''
    const pb = b.vector?.fillPaths.map((p) => p.d).join('') ?? ''
    content = pa === pb ? 1 : 0.4
  }

  // Weights tuned so that an identical name plus a plausible position wins,
  // but a name alone can't drag a match across the entire frame.
  const score =
    nameScore * 0.3 +
    path * 0.12 +
    geo.proximity * 0.18 +
    geo.areaRatio * 0.08 +
    geo.aspect * 0.06 +
    fill * 0.08 +
    content * 0.13 +
    zScore * 0.05

  return { score, travel: geo.travel }
}

/**
 * Kinds that may morph into one another. Letting text become a rectangle
 * produces technically-valid nonsense, so the taxonomy is a hard gate.
 */
function compatible(a: Element, b: Element): boolean {
  if (a.kind === b.kind) return true
  // An icon swapped for a filled shape is a real and common redesign move.
  return (
    (a.kind === 'vector' && b.kind === 'box') || (a.kind === 'box' && b.kind === 'vector')
  )
}

export function matchScenes(before: Scene, after: Scene): MatchResult {
  const diagonal = Math.max(1, Math.hypot(
    Math.max(before.width, after.width),
    Math.max(before.height, after.height),
  ))
  const maxZ = Math.max(before.elements.length, after.elements.length)

  const usedFrom = new Set<string>()
  const usedTo = new Set<string>()
  const pairs: MorphPair[] = []

  // Pass 1: identical name and identical ancestor path. These are effectively
  // certain, and locking them first stops a greedy pass from stealing them.
  const byKey = new Map<string, Element[]>()
  for (const el of after.elements) {
    const key = `${el.kind}|${normalizeName(el.name)}|${el.path.map(normalizeName).join('/')}`
    const list = byKey.get(key)
    if (list) list.push(el)
    else byKey.set(key, [el])
  }

  for (const from of before.elements) {
    const key = `${from.kind}|${normalizeName(from.name)}|${from.path.map(normalizeName).join('/')}`
    const candidates = (byKey.get(key) ?? []).filter((el) => !usedTo.has(el.id))
    if (candidates.length !== 1) continue // Ambiguous duplicates fall through.

    const to = candidates[0]
    const { score, travel } = scorePair(from, to, diagonal, maxZ)
    usedFrom.add(from.id)
    usedTo.add(to.id)
    pairs.push({ from, to, score: Math.max(score, 0.8), travel })
  }

  // Pass 2: score every remaining pair and take the best available greedily.
  // Good matches in this domain are rarely contested, so greedy lands within
  // a hair of optimal assignment at a fraction of the cost.
  const remainingFrom = before.elements.filter((el) => !usedFrom.has(el.id))
  const remainingTo = after.elements.filter((el) => !usedTo.has(el.id))

  const candidates: { from: Element; to: Element; score: number; travel: number }[] = []
  for (const from of remainingFrom) {
    for (const to of remainingTo) {
      if (!compatible(from, to)) continue
      const { score, travel } = scorePair(from, to, diagonal, maxZ)
      if (score >= ACCEPT_THRESHOLD) candidates.push({ from, to, score, travel })
    }
  }

  candidates.sort((x, y) => y.score - x.score)
  for (const c of candidates) {
    if (usedFrom.has(c.from.id) || usedTo.has(c.to.id)) continue
    usedFrom.add(c.from.id)
    usedTo.add(c.to.id)
    pairs.push(c)
  }

  return {
    pairs: pairs.sort((a, b) => a.from.z - b.from.z),
    exits: before.elements.filter((el) => !usedFrom.has(el.id)),
    enters: after.elements.filter((el) => !usedTo.has(el.id)),
  }
}

/** Did anything actually change? Used to warn on identical frames. */
export function summarizeMatch(result: MatchResult) {
  let moved = 0
  let resized = 0
  let recolored = 0
  let retyped = 0

  for (const p of result.pairs) {
    if (p.travel > 0.5) moved++
    if (Math.abs(p.from.rect.w - p.to.rect.w) > 0.5 || Math.abs(p.from.rect.h - p.to.rect.h) > 0.5) {
      resized++
    }
    const ca = primaryColor(p.from.fills)
    const cb = primaryColor(p.to.fills)
    if (ca && cb && colorDistance(ca, cb) > 0.01) recolored++
    if (p.from.text?.characters !== p.to.text?.characters) retyped++
  }

  return {
    matched: result.pairs.length,
    entered: result.enters.length,
    exited: result.exits.length,
    moved,
    resized,
    recolored,
    retyped,
  }
}
