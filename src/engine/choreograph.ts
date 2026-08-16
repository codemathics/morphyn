/**
 * Choreography — deciding when each element moves.
 *
 * If everything transitions at once you get a dissolve, and the eye can't tell
 * what became what. The readability of a before/after comes almost entirely
 * from ordering: things leave, the surviving structure travels, then the new
 * material lands into the space that was made for it. Overlapping those three
 * phases (rather than running them in sequence) is what makes it read as one
 * soft continuous move instead of three steps.
 *
 * Note on durations: the standards cap routine interactive UI at 300ms. This
 * output is explanatory film, which the same standards explicitly allow to run
 * longer. The studio's own chrome stays under 300ms — see ui/motion.css.
 */

import { EASING, type EasingName } from './easing'
import { matchScenes, type MatchResult, type MorphPair } from './match'
import type { Element, Scene } from './types'

export interface MotionConfig {
  /** Time the before state is held before anything moves, ms. */
  holdBefore: number
  /** Time the after state is held at the end, ms. */
  holdAfter: number

  morphDuration: number
  enterDuration: number
  exitDuration: number

  morphEasing: EasingName
  enterEasing: EasingName
  exitEasing: EasingName

  /** Base gap between staggered elements, ms. */
  stagger: number
  /** Hard cap on total stagger spread so big frames don't drag, ms. */
  maxStaggerSpread: number

  /** Delay before morphs begin, letting exits clear first, ms. */
  morphLead: number
  /** 0..1 — how far into the morph new elements start arriving. */
  enterOverlap: number

  /** 0..1 — intensity of the subtle camera push through the transition. */
  camera: number
  /** Peak blur applied during a crossfade, px. Bridges imperfect morphs. */
  crossBlur: number
  /** How far entering elements rise, px. */
  enterLift: number
  /** Scale entering elements start from. Never 0 — nothing truly vanishes. */
  enterScale: number
  /** Scale exiting elements settle to. */
  exitScale: number
}

export const PRESETS = {
  soft: {
    label: 'Soft',
    description: 'Generous and unhurried. Everything overlaps.',
    config: {
      holdBefore: 520,
      holdAfter: 760,
      morphDuration: 640,
      enterDuration: 380,
      exitDuration: 240,
      morphEasing: 'inOut',
      enterEasing: 'out',
      exitEasing: 'out',
      stagger: 26,
      maxStaggerSpread: 320,
      morphLead: 70,
      // New material lands after the surfaces have committed to their new
      // colour. Arriving earlier means fading a dark element in over a still
      // light background, which passes through grey and reads as a loading
      // skeleton rather than something arriving.
      enterOverlap: 0.58,
      camera: 0.5,
      crossBlur: 6,
      enterLift: 8,
      enterScale: 0.965,
      exitScale: 0.975,
    },
  },
  crisp: {
    label: 'Crisp',
    description: 'Product-fast. Capable rather than luxurious.',
    config: {
      holdBefore: 400,
      holdAfter: 600,
      morphDuration: 420,
      enterDuration: 260,
      exitDuration: 170,
      morphEasing: 'inOut',
      enterEasing: 'out',
      exitEasing: 'out',
      stagger: 16,
      maxStaggerSpread: 200,
      morphLead: 40,
      enterOverlap: 0.52,
      camera: 0.25,
      crossBlur: 3,
      enterLift: 6,
      enterScale: 0.975,
      exitScale: 0.985,
    },
  },
  cinematic: {
    label: 'Cinematic',
    description: 'Long lens. For hero shots and launch posts.',
    config: {
      holdBefore: 720,
      holdAfter: 980,
      morphDuration: 920,
      enterDuration: 520,
      exitDuration: 320,
      morphEasing: 'outSoft',
      enterEasing: 'outSoft',
      exitEasing: 'out',
      stagger: 42,
      maxStaggerSpread: 520,
      morphLead: 110,
      enterOverlap: 0.34,
      camera: 1,
      crossBlur: 10,
      enterLift: 12,
      enterScale: 0.95,
      exitScale: 0.965,
    },
  },
  spring: {
    label: 'Spring',
    description: 'Physical settle, with a restrained bounce.',
    config: {
      holdBefore: 480,
      holdAfter: 800,
      morphDuration: 720,
      enterDuration: 460,
      exitDuration: 220,
      morphEasing: 'spring',
      enterEasing: 'springSubtle',
      exitEasing: 'out',
      stagger: 30,
      maxStaggerSpread: 360,
      morphLead: 60,
      enterOverlap: 0.4,
      camera: 0.6,
      crossBlur: 5,
      enterLift: 10,
      enterScale: 0.96,
      exitScale: 0.98,
    },
  },
} satisfies Record<string, { label: string; description: string; config: MotionConfig }>

export type PresetName = keyof typeof PRESETS

export type TrackRole = 'morph' | 'enter' | 'exit'

export interface Track {
  key: string
  role: TrackRole
  from?: Element
  to?: Element
  start: number
  duration: number
  easing: EasingName
  /** Cached so the sampler doesn't recompute it per frame. */
  travel: number
}

export interface Timeline {
  before: Scene
  after: Scene
  config: MotionConfig
  match: MatchResult
  tracks: Track[]
  transitionStart: number
  transitionEnd: number
  duration: number
}

/** Reading order: top to bottom, then left to right within a band. */
function readingOrder(a: Element, b: Element): number {
  const band = 24
  const rowA = Math.floor(a.rect.y / band)
  const rowB = Math.floor(b.rect.y / band)
  if (rowA !== rowB) return rowA - rowB
  return a.rect.x - b.rect.x
}

/**
 * How much an element visually changes. Big movers and big resizes lead the
 * wave; a swatch that only shifts hue shouldn't set the pace for the frame.
 */
function significance(from: Element, to: Element, travel: number): number {
  const dw = Math.abs(to.rect.w - from.rect.w)
  const dh = Math.abs(to.rect.h - from.rect.h)
  return travel + (dw + dh) * 0.5
}

function spacing(base: number, cap: number, count: number): number {
  if (count <= 1) return 0
  const total = base * (count - 1)
  return total <= cap ? base : cap / (count - 1)
}

function contains(outer: Element, inner: Element, slack = 1): boolean {
  return (
    outer.rect.x - slack <= inner.rect.x &&
    outer.rect.y - slack <= inner.rect.y &&
    outer.rect.x + outer.rect.w + slack >= inner.rect.x + inner.rect.w &&
    outer.rect.y + outer.rect.h + slack >= inner.rect.y + inner.rect.h
  )
}

/**
 * Assign a stagger rank per *visual unit* rather than per element.
 *
 * A button and its label are two layers but one object. Given independent
 * stagger offsets they set off at different moments and visibly come apart
 * mid-flight — the label sliding out of its own pill. Anything nested inside
 * another element that travels the same way inherits that element's rank, so
 * composites move as one. Rows whose contents travel with them lock together
 * for the same reason; a row whose contents move differently does not, which
 * is exactly when you want to see them move separately.
 */
function assignStaggerRanks(pairs: MorphPair[]): Map<string, number> {
  const byAreaDesc = [...pairs].sort(
    (a, b) => b.from.rect.w * b.from.rect.h - a.from.rect.w * a.from.rect.h,
  )

  const ranked: { pair: MorphPair; rank: number }[] = []
  const ranks = new Map<string, number>()
  let next = 0

  const travelOf = (p: MorphPair) => ({
    dx: p.to.rect.x - p.from.rect.x,
    dy: p.to.rect.y - p.from.rect.y,
  })

  for (const pair of byAreaDesc) {
    const travel = travelOf(pair)

    // Smallest already-ranked ancestor that moves the same way.
    let host: { pair: MorphPair; rank: number } | null = null
    for (const candidate of ranked) {
      if (!contains(candidate.pair.from, pair.from) || !contains(candidate.pair.to, pair.to)) {
        continue
      }
      // Tolerance scales with the *child*, not the container. A label inside a
      // row drifts a couple of px relative to it and should still be treated as
      // part of it; a row inside a card drifts much further and should not.
      // Using the container's size instead would swallow the entire frame into
      // one group and flatten the stagger away entirely.
      const tolerance = Math.max(3, 0.15 * Math.min(pair.from.rect.w, pair.from.rect.h))
      const hostTravel = travelOf(candidate.pair)
      if (
        Math.abs(hostTravel.dx - travel.dx) > tolerance ||
        Math.abs(hostTravel.dy - travel.dy) > tolerance
      ) {
        continue
      }
      const area = candidate.pair.from.rect.w * candidate.pair.from.rect.h
      if (!host || area < host.pair.from.rect.w * host.pair.from.rect.h) host = candidate
    }

    const rank = host ? host.rank : next++
    ranks.set(pair.from.id, rank)
    ranked.push({ pair, rank })
  }

  return ranks
}

export function buildTimeline(
  before: Scene,
  after: Scene,
  config: MotionConfig,
  precomputed?: MatchResult,
): Timeline {
  const match = precomputed ?? matchScenes(before, after)
  const tracks: Track[] = []

  const transitionStart = config.holdBefore

  // Exits first, in reading order, so the frame empties the way you'd read it.
  const exits = [...match.exits].sort(readingOrder)
  const exitGap = spacing(config.stagger, config.maxStaggerSpread * 0.6, exits.length)
  exits.forEach((el, i) => {
    tracks.push({
      key: `exit:${el.id}`,
      role: 'exit',
      from: el,
      start: transitionStart + exitGap * i,
      duration: config.exitDuration,
      easing: config.exitEasing,
      travel: 0,
    })
  })

  // Morphs, biggest movers leading, but grouped so composites stay intact.
  const groupRanks = assignStaggerRanks(match.pairs)

  // Order the *groups* by significance, then map each group to a slot. Ranking
  // per element would let a group's members land in non-adjacent slots and
  // reintroduce the drift that grouping exists to prevent.
  const groupSignificance = new Map<number, number>()
  for (const pair of match.pairs) {
    const rank = groupRanks.get(pair.from.id) ?? 0
    const value = significance(pair.from, pair.to, pair.travel)
    groupSignificance.set(rank, Math.max(groupSignificance.get(rank) ?? 0, value))
  }

  const orderedGroups = [...groupSignificance.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([rank]) => rank)
  const slotOf = new Map(orderedGroups.map((rank, index) => [rank, index]))

  const morphGap = spacing(config.stagger, config.maxStaggerSpread, orderedGroups.length)
  const morphStart = transitionStart + config.morphLead

  for (const pair of match.pairs) {
    const slot = slotOf.get(groupRanks.get(pair.from.id) ?? 0) ?? 0
    tracks.push({
      key: `morph:${pair.from.id}->${pair.to.id}`,
      role: 'morph',
      from: pair.from,
      to: pair.to,
      start: morphStart + morphGap * slot,
      duration: config.morphDuration,
      easing: config.morphEasing,
      travel: pair.travel,
    })
  }

  // Enters overlap the morph rather than waiting for it, which is what makes
  // the whole thing feel like one move instead of a sequence.
  const enters = [...match.enters].sort(readingOrder)
  const enterGap = spacing(config.stagger, config.maxStaggerSpread, enters.length)
  const enterStart = morphStart + config.morphDuration * config.enterOverlap
  enters.forEach((el, i) => {
    tracks.push({
      key: `enter:${el.id}`,
      role: 'enter',
      to: el,
      start: enterStart + enterGap * i,
      duration: config.enterDuration,
      easing: config.enterEasing,
      travel: 0,
    })
  })

  const transitionEnd = tracks.reduce(
    (max, t) => Math.max(max, t.start + t.duration),
    transitionStart,
  )

  return {
    before,
    after,
    config,
    match,
    tracks,
    transitionStart,
    transitionEnd,
    duration: transitionEnd + config.holdAfter,
  }
}

/**
 * Reduced-motion variant: keep the opacity story that explains the change,
 * drop the travel and scale that can cause vestibular discomfort.
 */
export function reduceConfig(config: MotionConfig): MotionConfig {
  return {
    ...config,
    camera: 0,
    enterLift: 0,
    enterScale: 1,
    exitScale: 1,
    stagger: Math.min(config.stagger, 12),
    morphEasing: 'ease',
    enterEasing: 'ease',
    exitEasing: 'ease',
  }
}

export { EASING }
