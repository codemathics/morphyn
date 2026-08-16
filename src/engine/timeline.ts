/**
 * The sampler: timeline + time -> a complete description of one frame.
 *
 * This is deliberately a pure function with no memory of the previous frame.
 * The live preview calls it from requestAnimationFrame; the exporter calls it
 * at exact frame boundaries in a headless browser. Because neither integrates
 * state, what you scrub to is exactly what renders to video — no drift, no
 * dropped-frame artefacts, and seeking backwards costs the same as forwards.
 */

import { EASING, progress, resolveEasing } from './easing'
import { mixColor } from './color'
import { morphPath } from './path'
import type { MotionConfig, Timeline, Track } from './choreograph'
import type {
  Effect,
  Element,
  ElementKind,
  GradientStop,
  Paint,
  Rect,
  TextSpec,
  VectorPath,
} from './types'

export interface FillLayer {
  paints: Paint[]
  opacity: number
}

export interface RenderNode {
  key: string
  z: number
  kind: ElementKind
  figmaType: string
  name: string

  rect: Rect
  rotation: number
  /** Extra translation applied after layout, for lift and crossfade offsets. */
  offset: { x: number; y: number }
  /** Multiplicative scale about the centre. Never reaches 0. */
  scale: number
  opacity: number
  blur: number

  radius: [number, number, number, number]
  isEllipse: boolean
  fillLayers: FillLayer[]
  strokes: Paint[]
  strokeWeight: number
  strokeAlign: 'INSIDE' | 'OUTSIDE' | 'CENTER'
  dashPattern: number[]
  effects: Effect[]
  clip: Rect | null
  blendMode: string

  text?: TextSpec
  vectorPaths?: { fill: VectorPath[]; stroke: VectorPath[] }
  /** Figma's own render, for nodes that could not be rebuilt. */
  imageFallback?: string
  /** Inline SVG markup from Figma, for vectors. */
  vectorSvg?: string
}

export interface Frame {
  time: number
  width: number
  height: number
  radius: [number, number, number, number]
  background: FillLayer[]
  nodes: RenderNode[]
  /** Whole-scene push. Applied by the stage, not baked into nodes. */
  cameraScale: number
  phase: 'before' | 'transition' | 'after'
  /** 0..1 across the transition window. */
  progress: number
  /**
   * True on the return leg of a loop, where the timeline runs after -> before.
   * Anything that names the two states has to swap with it, or the clip claims
   * it is travelling to "After" while visibly returning to the original.
   */
  reversed: boolean
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

function lerpRect(a: Rect, b: Rect, t: number): Rect {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    w: lerp(a.w, b.w, t),
    h: lerp(a.h, b.h, t),
  }
}

function lerpRadius(
  a: [number, number, number, number],
  b: [number, number, number, number],
  t: number,
): [number, number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t), lerp(a[3], b[3], t)]
}

/* ---------------------------------------------------------------- gradients */

function colorAtPosition(stops: GradientStop[], pos: number) {
  if (!stops.length) return { r: 0, g: 0, b: 0, a: 0 }
  if (pos <= stops[0].position) return stops[0].color
  if (pos >= stops[stops.length - 1].position) return stops[stops.length - 1].color

  for (let i = 1; i < stops.length; i++) {
    const prev = stops[i - 1]
    const next = stops[i]
    if (pos <= next.position) {
      const span = next.position - prev.position
      const local = span <= 0 ? 0 : (pos - prev.position) / span
      return mixColor(prev.color, next.color, local)
    }
  }
  return stops[stops.length - 1].color
}

/**
 * Gradients with different stop counts can still tween: resample both onto the
 * union of their stop positions first. A two-stop gradient becoming a
 * three-stop one then moves smoothly instead of popping.
 */
function mixStops(a: GradientStop[], b: GradientStop[], t: number): GradientStop[] {
  const positions = [...new Set([...a.map((s) => s.position), ...b.map((s) => s.position)])].sort(
    (x, y) => x - y,
  )
  return positions.map((position) => ({
    position,
    color: mixColor(colorAtPosition(a, position), colorAtPosition(b, position), t),
  }))
}

function mixPaint(a: Paint, b: Paint, t: number): Paint | null {
  if (a.kind !== b.kind) return null

  if (a.kind === 'solid' && b.kind === 'solid') {
    return {
      kind: 'solid',
      color: mixColor(a.color, b.color, t),
      opacity: lerp(a.opacity, b.opacity, t),
      blendMode: t < 0.5 ? a.blendMode : b.blendMode,
    }
  }

  if (a.kind === 'linear' && b.kind === 'linear') {
    return {
      kind: 'linear',
      stops: mixStops(a.stops, b.stops, t),
      from: { x: lerp(a.from.x, b.from.x, t), y: lerp(a.from.y, b.from.y, t) },
      to: { x: lerp(a.to.x, b.to.x, t), y: lerp(a.to.y, b.to.y, t) },
      opacity: lerp(a.opacity, b.opacity, t),
      blendMode: t < 0.5 ? a.blendMode : b.blendMode,
    }
  }

  if (
    (a.kind === 'radial' || a.kind === 'angular' || a.kind === 'diamond') &&
    (b.kind === 'radial' || b.kind === 'angular' || b.kind === 'diamond')
  ) {
    return {
      kind: a.kind,
      stops: mixStops(a.stops, b.stops, t),
      handles: [0, 1, 2].map((i) => ({
        x: lerp(a.handles[i].x, b.handles[i].x, t),
        y: lerp(a.handles[i].y, b.handles[i].y, t),
      })) as Extract<Paint, { kind: 'radial' }>['handles'],
      opacity: lerp(a.opacity, b.opacity, t),
      blendMode: t < 0.5 ? a.blendMode : b.blendMode,
    }
  }

  if (a.kind === 'image' && b.kind === 'image') {
    // Two different photographs have no meaningful midpoint, so a changed
    // source crossfades as two layers rather than pretending to tween.
    if (a.url !== b.url) return null
    return { ...b, opacity: lerp(a.opacity, b.opacity, t), rotation: lerp(a.rotation, b.rotation, t) }
  }

  return null
}

/**
 * Fill sets either tween as one layer or crossfade as two. Crossfading is the
 * honest fallback when the paint types genuinely differ — a solid becoming a
 * photograph has no intermediate state worth inventing.
 */
function mixFills(a: Paint[], b: Paint[], t: number): FillLayer[] {
  if (!a.length && !b.length) return []

  if (a.length === b.length) {
    const mixed: Paint[] = []
    let ok = true
    for (let i = 0; i < a.length; i++) {
      const m = mixPaint(a[i], b[i], t)
      if (!m) {
        ok = false
        break
      }
      mixed.push(m)
    }
    if (ok) return [{ paints: mixed, opacity: 1 }]
  }

  const eased = EASING.ease(t)
  const layers: FillLayer[] = []
  if (a.length) layers.push({ paints: a, opacity: 1 - eased })
  if (b.length) layers.push({ paints: b, opacity: eased })
  return layers
}

/* ------------------------------------------------------------------ effects */

/** A shadow at zero strength, so shadows grow in rather than pop. */
function fadeEffect(e: Effect): Effect {
  if (e.kind === 'drop-shadow' || e.kind === 'inner-shadow') {
    return { ...e, color: { ...e.color, a: 0 } }
  }
  return { ...e, radius: 0 }
}

function mixEffect(a: Effect, b: Effect, t: number): Effect {
  if (
    (a.kind === 'drop-shadow' || a.kind === 'inner-shadow') &&
    (b.kind === 'drop-shadow' || b.kind === 'inner-shadow')
  ) {
    return {
      kind: t < 0.5 ? a.kind : b.kind,
      color: mixColor(a.color, b.color, t),
      offset: { x: lerp(a.offset.x, b.offset.x, t), y: lerp(a.offset.y, b.offset.y, t) },
      radius: lerp(a.radius, b.radius, t),
      spread: lerp(a.spread, b.spread, t),
    }
  }
  if (
    (a.kind === 'layer-blur' || a.kind === 'background-blur') &&
    (b.kind === 'layer-blur' || b.kind === 'background-blur')
  ) {
    return { kind: t < 0.5 ? a.kind : b.kind, radius: lerp(a.radius, b.radius, t) }
  }
  return t < 0.5 ? a : b
}

function mixEffects(a: Effect[], b: Effect[], t: number): Effect[] {
  const count = Math.max(a.length, b.length)
  const out: Effect[] = []
  for (let i = 0; i < count; i++) {
    const from = a[i] ?? (b[i] ? fadeEffect(b[i]) : undefined)
    const to = b[i] ?? (a[i] ? fadeEffect(a[i]) : undefined)
    if (!from || !to) continue
    out.push(mixEffect(from, to, t))
  }
  return out
}

/* --------------------------------------------------------------------- text */

function mixText(a: TextSpec, b: TextSpec, t: number): TextSpec {
  return {
    ...(t < 0.5 ? a : b),
    fontSize: lerp(a.fontSize, b.fontSize, t),
    letterSpacing: lerp(a.letterSpacing, b.letterSpacing, t),
    lineHeight:
      a.lineHeight != null && b.lineHeight != null ? lerp(a.lineHeight, b.lineHeight, t) : null,
    // Variable fonts interpolate weight continuously; static families snap to
    // the nearest cut, which still beats a hard swap at the midpoint.
    fontWeight: lerp(a.fontWeight, b.fontWeight, t),
  }
}

/* ------------------------------------------------------------------ vectors */

function mixVectorPaths(
  a: VectorPath[],
  b: VectorPath[],
  t: number,
  from: Rect,
  to: Rect,
  current: Rect,
): { paths: VectorPath[]; interpolable: boolean } {
  if (a.length !== b.length) {
    return { paths: t < 0.5 ? a : b, interpolable: false }
  }

  const paths: VectorPath[] = []
  let interpolable = true

  for (let i = 0; i < a.length; i++) {
    // Paths are node-local, so normalize both into the *current* box before
    // tweening. Otherwise a resizing container scales the geometry twice.
    const sxA = from.w ? current.w / from.w : 1
    const syA = from.h ? current.h / from.h : 1
    const sxB = to.w ? current.w / to.w : 1
    const syB = to.h ? current.h / to.h : 1

    const morph = morphPath(
      scaleIfNeeded(a[i].d, sxA, syA),
      scaleIfNeeded(b[i].d, sxB, syB),
    )
    if (!morph.interpolable) interpolable = false
    paths.push({
      d: morph.at(t),
      windingRule: t < 0.5 ? a[i].windingRule : b[i].windingRule,
    })
  }

  return { paths, interpolable }
}

// Imported lazily to keep the hot path free of a call when nothing scales.
import { scalePath } from './path'
function scaleIfNeeded(d: string, sx: number, sy: number): string {
  return sx === 1 && sy === 1 ? d : scalePath(d, sx, sy)
}

/* ------------------------------------------------------------------ builder */

function baseNode(el: Element, key: string): RenderNode {
  return {
    key,
    z: el.z,
    kind: el.kind,
    figmaType: el.figmaType,
    name: el.name,
    rect: el.rect,
    rotation: el.rotation,
    offset: { x: 0, y: 0 },
    scale: 1,
    opacity: el.opacity,
    blur: 0,
    radius: el.radius,
    isEllipse: el.isEllipse,
    fillLayers: el.fills.length ? [{ paints: el.fills, opacity: 1 }] : [],
    strokes: el.strokes,
    strokeWeight: el.strokeWeight,
    strokeAlign: el.strokeAlign,
    dashPattern: el.dashPattern,
    effects: el.effects,
    clip: el.clip,
    blendMode: el.blendMode,
    text: el.text,
    vectorPaths: el.vector ? { fill: el.vector.fillPaths, stroke: el.vector.strokePaths } : undefined,
    imageFallback: el.imageFallback,
    vectorSvg: el.vectorSvg,
  }
}

function morphNodes(track: Track, t: number, config: MotionConfig): RenderNode[] {
  const from = track.from!
  const to = track.to!

  const rect = lerpRect(from.rect, to.rect, t)
  const node = baseNode(to, track.key)
  node.rect = rect
  node.rotation = lerp(from.rotation, to.rotation, t)
  node.opacity = lerp(from.opacity, to.opacity, t)
  node.radius = lerpRadius(from.radius, to.radius, t)
  node.isEllipse = t < 0.5 ? from.isEllipse : to.isEllipse
  // Colour moves on a steeper curve than geometry. This is the single rule
  // that separates a morph from a dissolve.
  //
  // On a light-to-dark redesign every surface travels white -> near-black while
  // its text travels the opposite way. Interpolated at the same rate as the
  // geometry, they all arrive at mid-grey together and the frame spends a third
  // of the transition as an unreadable fog. Letting shapes glide on their own
  // easing while colours commit quickly through the ambiguous band keeps the
  // frame legible the whole way through, and reads as more decisive rather than
  // more abrupt.
  const colorT = EASING.snapThrough(t)
  node.fillLayers = mixFills(from.fills, to.fills, colorT)
  node.strokeWeight = lerp(from.strokeWeight, to.strokeWeight, t)
  node.strokes = mixFills(from.strokes, to.strokes, colorT)[0]?.paints ?? to.strokes
  node.effects = mixEffects(from.effects, to.effects, t)
  // Clip boxes are inherited state, not visual state; swap at the midpoint
  // rather than tweening two unrelated rectangles.
  node.clip = t < 0.5 ? from.clip : to.clip
  node.z = t < 0.5 ? from.z : to.z
  // baseNode() seeds from `to`; at rest on the before-frame that is the wrong
  // artwork. Endpoints are exact, the band between them is handled below.
  if (t <= 0) node.vectorSvg = from.vectorSvg

  // Vectors that share a command structure tween; the rest crossfade.
  if (from.vector && to.vector) {
    const fill = mixVectorPaths(from.vector.fillPaths, to.vector.fillPaths, t, from.rect, to.rect, rect)
    const stroke = mixVectorPaths(
      from.vector.strokePaths, to.vector.strokePaths, t, from.rect, to.rect, rect,
    )
    node.vectorPaths = { fill: fill.paths, stroke: stroke.paths }

    /*
     * Figma's markup is a *static* render: it cannot tween, and its colours are
     * baked into the paths, so it overrides the animated paint above. Keeping it
     * on a pair that genuinely changes would freeze the icon on the after-state
     * for the whole transition. Hand back to the interpolated geometry, and only
     * hold the exact markup when both sides are the same artwork anyway.
     */
    if (from.vectorSvg !== to.vectorSvg && t > 0 && t < 1) node.vectorSvg = undefined

    if (!fill.interpolable && t > 0 && t < 1) {
      return crossfadePair(node, track, t, config, (n, side) => {
        const v = side === 'from' ? from.vector! : to.vector!
        const src = side === 'from' ? from.rect : to.rect
        const sx = src.w ? rect.w / src.w : 1
        const sy = src.h ? rect.h / src.h : 1
        n.vectorPaths = {
          fill: v.fillPaths.map((p) => ({ ...p, d: scaleIfNeeded(p.d, sx, sy) })),
          stroke: v.strokePaths.map((p) => ({ ...p, d: scaleIfNeeded(p.d, sx, sy) })),
        }
        // Each half draws its own icon. baseNode() copied the *after* markup
        // onto the shared node, so without this the outgoing copy renders the
        // incoming artwork and the crossfade shows one icon stacked on itself.
        n.vectorSvg = side === 'from' ? from.vectorSvg : to.vectorSvg
        n.fillLayers = side === 'from' ? [{ paints: from.fills, opacity: 1 }] : [{ paints: to.fills, opacity: 1 }]
      })
    }
  }

  // Text: identical copy tweens its style; changed copy crossfades in place
  // while the box itself keeps morphing underneath.
  if (from.text && to.text) {
    if (from.text.characters === to.text.characters) {
      node.text = mixText(from.text, to.text, t)
    } else if (t > 0 && t < 1) {
      return crossfadePair(node, track, t, config, (n, side) => {
        n.text = side === 'from' ? from.text : to.text
        n.fillLayers = side === 'from'
          ? [{ paints: from.fills, opacity: 1 }]
          : [{ paints: to.fills, opacity: 1 }]
      })
    } else {
      node.text = t < 0.5 ? from.text : to.text
    }
  }

  return [node]
}

/**
 * Split one morphing node into an outgoing and an incoming copy sharing the
 * same animated box. The pair is offset in opposite directions and blurred at
 * the crossover, which bridges the fact that the two contents are unrelated.
 */
function crossfadePair(
  node: RenderNode,
  track: Track,
  t: number,
  config: MotionConfig,
  apply: (node: RenderNode, side: 'from' | 'to') => void,
): RenderNode[] {
  // Both halves are driven by ONE parameter with complementary opacity, so the
  // pair always sums to full strength. Easing them independently — even with a
  // generous overlap — leaves a window where the outgoing has finished and the
  // incoming has barely begun, and the content visibly drops out.
  const u = EASING.inOut(progress(t, 0.3, 0.42))

  const lift = Math.max(3, config.enterLift * 0.5)
  const peakBlur = config.crossBlur
  // Blur peaks at the handover and is gone at both ends, so the bridge is only
  // present while there's genuinely something to bridge.
  const bridge = Math.sin(Math.PI * u)

  const outgoing: RenderNode = {
    ...node,
    key: `${track.key}:out`,
    offset: { x: 0, y: -lift * u },
    opacity: node.opacity * (1 - u),
    blur: peakBlur * bridge,
    scale: 1 - 0.012 * u,
  }
  apply(outgoing, 'from')

  const incoming: RenderNode = {
    ...node,
    key: `${track.key}:in`,
    z: node.z + 0.5,
    offset: { x: 0, y: lift * (1 - u) },
    opacity: node.opacity * u,
    blur: peakBlur * bridge,
    scale: 1 - 0.012 * (1 - u),
  }
  apply(incoming, 'to')

  const nodes: RenderNode[] = []
  if (outgoing.opacity > 0.001) nodes.push(outgoing)
  if (incoming.opacity > 0.001) nodes.push(incoming)
  return nodes.length ? nodes : [node]
}

function enterNode(track: Track, t: number, config: MotionConfig): RenderNode | null {
  const el = track.to!
  if (t <= 0) return null
  const node = baseNode(el, track.key)
  node.opacity = el.opacity * t
  node.scale = lerp(config.enterScale, 1, t)
  node.offset = { x: 0, y: lerp(config.enterLift, 0, t) }
  // A touch of blur on arrival reads as depth of field rather than a hard cut.
  node.blur = lerp(config.crossBlur * 0.5, 0, Math.min(1, t * 1.6))
  return node
}

function exitNode(track: Track, t: number, config: MotionConfig): RenderNode | null {
  const el = track.from!
  if (t >= 1) return null
  const node = baseNode(el, track.key)
  node.opacity = el.opacity * (1 - t)
  node.scale = lerp(1, config.exitScale, t)
  node.blur = lerp(0, config.crossBlur * 0.5, t)
  return node
}

/* ------------------------------------------------------------------ sampler */

/**
 * A loop that returns to the start instead of cutting to it.
 *
 * Playing the forward timeline backwards would be simpler, but time-reversing a
 * curve turns every ease-out into an ease-in, so the return leg would creep and
 * then slam. Building a genuine after-to-before timeline keeps the easing
 * pointing the right way on both legs, and the two ends already agree because
 * the return starts on exactly the frame the forward pass finished on.
 */
export interface LoopedTimeline {
  forward: Timeline
  back: Timeline | null
  duration: number
}

export function makeLoop(forward: Timeline, back: Timeline | null): LoopedTimeline {
  return {
    forward,
    back,
    duration: forward.duration + (back?.duration ?? 0),
  }
}

export function sampleLoop(loop: LoopedTimeline, time: number): Frame {
  const t = Math.max(0, Math.min(loop.duration, time))
  if (!loop.back || t <= loop.forward.duration) return sampleTimeline(loop.forward, t)
  return { ...sampleTimeline(loop.back, t - loop.forward.duration), reversed: true }
}

export function sampleTimeline(timeline: Timeline, time: number): Frame {
  const { config, before, after, tracks } = timeline
  const clamped = Math.max(0, Math.min(timeline.duration, time))

  const span = Math.max(1, timeline.transitionEnd - timeline.transitionStart)
  const rawProgress = progress(clamped, timeline.transitionStart, span)
  const globalT = EASING.inOutSoft(rawProgress)
  // The artboard's own colour follows the same commit-quickly rule as every
  // element's. Left on the slow curve it lags behind the cards sitting on it,
  // which is what produced a light backdrop under an already-dark surface.
  const globalColorT = EASING.snapThrough(rawProgress)

  const nodes: RenderNode[] = []

  for (const track of tracks) {
    const local = progress(clamped, track.start, track.duration)
    const eased = resolveEasing(track.easing)(local)

    if (track.role === 'morph') {
      nodes.push(...morphNodes(track, eased, config))
    } else if (track.role === 'enter') {
      const node = enterNode(track, eased, config)
      if (node) nodes.push(node)
    } else {
      const node = exitNode(track, eased, config)
      if (node) nodes.push(node)
    }
  }

  nodes.sort((a, b) => a.z - b.z)

  // A gentle push that peaks mid-transition and returns. Large enough to feel
  // like a camera, small enough that you can't consciously name it.
  const cameraScale = 1 + config.camera * 0.014 * Math.sin(Math.PI * rawProgress)

  const phase: Frame['phase'] =
    clamped < timeline.transitionStart
      ? 'before'
      : clamped >= timeline.transitionEnd
        ? 'after'
        : 'transition'

  return {
    time: clamped,
    width: lerp(before.width, after.width, globalT),
    height: lerp(before.height, after.height, globalT),
    radius: lerpRadius(before.radius, after.radius, globalT),
    background: mixFills(before.background, after.background, globalColorT),
    nodes,
    cameraScale,
    phase,
    progress: rawProgress,
    reversed: false,
  }
}
