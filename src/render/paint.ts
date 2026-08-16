/**
 * Paint -> CSS.
 *
 * Figma's gradient model is the SVG/CSS model expressed in unit space, so the
 * conversion is exact rather than approximate — provided we do the work of
 * mapping unit-space handles onto the element's real pixel box, including the
 * non-uniform scaling you get whenever the box isn't square.
 */

import { cssColor } from '../engine/color'
import type { Effect, Paint, RGBA, Rect } from '../engine/types'

/** Figma applies paint opacity on top of the colour's own alpha. */
function withOpacity(color: RGBA, opacity: number): string {
  return cssColor({ ...color, a: color.a * opacity })
}

function stopList(
  stops: { position: number; color: RGBA }[],
  opacity: number,
): string {
  return stops
    .map((s) => `${withOpacity(s.color, opacity)} ${(s.position * 100).toFixed(2)}%`)
    .join(', ')
}

/**
 * One CSS background layer for one paint.
 *
 * `box` is needed because Figma expresses gradient handles in unit space; a
 * 45-degree handle on a 400x100 box is not a 45-degree gradient on screen.
 */
export function paintToCss(paint: Paint, box: { w: number; h: number }): string | null {
  const w = Math.max(1, box.w)
  const h = Math.max(1, box.h)

  switch (paint.kind) {
    case 'solid': {
      const c = withOpacity(paint.color, paint.opacity)
      return `linear-gradient(${c}, ${c})`
    }

    case 'linear': {
      // Figma places the gradient between two arbitrary handles. CSS always
      // draws along a line through the box centre whose length it derives from
      // the angle. So we project Figma's handles onto the line CSS will draw
      // and restate the stops as positions on *that* line. Skipping this step
      // is the usual reason exported gradients look subtly shifted.
      const sx = paint.from.x * w
      const sy = paint.from.y * h
      const dx = paint.to.x * w - sx
      const dy = paint.to.y * h - sy
      const D = Math.hypot(dx, dy)

      if (D < 1e-6) {
        const c = withOpacity(paint.stops[0]?.color ?? { r: 0, g: 0, b: 0, a: 0 }, paint.opacity)
        return `linear-gradient(${c}, ${c})`
      }

      const angleRad = Math.atan2(dx, -dy)
      const angleDeg = (angleRad * 180) / Math.PI

      // The length CSS gives its gradient line for this angle.
      const L = Math.abs(w * Math.sin(angleRad)) + Math.abs(h * Math.cos(angleRad))
      if (L < 1e-6) {
        const c = withOpacity(paint.stops[0]?.color ?? { r: 0, g: 0, b: 0, a: 0 }, paint.opacity)
        return `linear-gradient(${c}, ${c})`
      }

      // Where Figma's start handle sits along the CSS line, as a fraction.
      const ux = dx / D
      const uy = dy / D
      const startProjection = ((sx - w / 2) * ux + (sy - h / 2) * uy + L / 2) / L
      const scale = D / L

      const mapped = paint.stops.map((s) => ({
        color: s.color,
        position: startProjection + s.position * scale,
      }))

      return `linear-gradient(${angleDeg.toFixed(3)}deg, ${stopList(mapped, paint.opacity)})`
    }

    case 'radial':
    case 'diamond': {
      const [p0, p1, p2] = paint.handles
      const cx = p0.x * 100
      const cy = p0.y * 100
      // Convert both radius handles to pixels before taking a magnitude —
      // unit space is stretched by the box, so a "0.5" radius is a different
      // number of pixels on each axis.
      const rx = Math.hypot((p1.x - p0.x) * w, (p1.y - p0.y) * h)
      const ry = Math.hypot((p2.x - p0.x) * w, (p2.y - p0.y) * h)
      // CSS radial gradients cannot rotate their ellipse. Rotated radial fills
      // are rare in product UI; when one appears it draws on its axis-aligned
      // bounds, which is a bounded and visible approximation rather than a
      // silent one.
      return `radial-gradient(ellipse ${Math.max(0.01, rx).toFixed(2)}px ${Math.max(0.01, ry).toFixed(2)}px at ${cx.toFixed(2)}% ${cy.toFixed(2)}%, ${stopList(paint.stops, paint.opacity)})`
    }

    case 'angular': {
      const [p0, p1] = paint.handles
      const cx = p0.x * 100
      const cy = p0.y * 100
      const from = (Math.atan2((p1.y - p0.y) * h, (p1.x - p0.x) * w) * 180) / Math.PI + 90
      return `conic-gradient(from ${from.toFixed(2)}deg at ${cx.toFixed(2)}% ${cy.toFixed(2)}%, ${stopList(paint.stops, paint.opacity)})`
    }

    case 'image':
      return `url("${paint.url}")`

    default:
      return null
  }
}

export interface BackgroundCss {
  backgroundImage: string
  backgroundSize: string
  backgroundPosition: string
  backgroundRepeat: string
  backgroundBlendMode: string
}

const BLEND: Record<string, string> = {
  NORMAL: 'normal',
  MULTIPLY: 'multiply',
  SCREEN: 'screen',
  OVERLAY: 'overlay',
  DARKEN: 'darken',
  LIGHTEN: 'lighten',
  COLOR_DODGE: 'color-dodge',
  COLOR_BURN: 'color-burn',
  HARD_LIGHT: 'hard-light',
  SOFT_LIGHT: 'soft-light',
  DIFFERENCE: 'difference',
  EXCLUSION: 'exclusion',
  HUE: 'hue',
  SATURATION: 'saturation',
  COLOR: 'color',
  LUMINOSITY: 'luminosity',
}

export function blendMode(mode: string): string {
  return BLEND[mode] ?? 'normal'
}

function imageSize(paint: Extract<Paint, { kind: 'image' }>): string {
  switch (paint.scaleMode) {
    case 'FIT':
      return 'contain'
    case 'STRETCH':
      return '100% 100%'
    case 'TILE':
      return `${(paint.scalingFactor * 100).toFixed(2)}%`
    case 'FILL':
    default:
      return 'cover'
  }
}

/**
 * Figma paints the *first* fill at the bottom of the stack; CSS paints the
 * first background layer on top. The list is reversed here so the two agree.
 */
export function paintsToBackground(paints: Paint[], box: Rect): BackgroundCss {
  const images: string[] = []
  const sizes: string[] = []
  const positions: string[] = []
  const repeats: string[] = []
  const blends: string[] = []

  for (const paint of [...paints].reverse()) {
    const css = paintToCss(paint, box)
    if (!css) continue
    images.push(css)
    blends.push(blendMode(paint.blendMode))
    if (paint.kind === 'image') {
      sizes.push(imageSize(paint))
      positions.push('center')
      repeats.push(paint.scaleMode === 'TILE' ? 'repeat' : 'no-repeat')
    } else {
      sizes.push('100% 100%')
      positions.push('0 0')
      repeats.push('no-repeat')
    }
  }

  return {
    backgroundImage: images.join(', '),
    backgroundSize: sizes.join(', '),
    backgroundPosition: positions.join(', '),
    backgroundRepeat: repeats.join(', '),
    backgroundBlendMode: blends.join(', '),
  }
}

/** First paint that can supply a text colour. */
export function textColor(paints: Paint[]): string {
  for (const paint of paints) {
    if (paint.kind === 'solid') return withOpacity(paint.color, paint.opacity)
  }
  return 'currentColor'
}

export function hasGradientFill(paints: Paint[]): boolean {
  return paints.some(
    (p) => p.kind === 'linear' || p.kind === 'radial' || p.kind === 'angular' || p.kind === 'diamond',
  )
}

/**
 * Shadows and strokes share the box-shadow property, so they're built together.
 * Using box-shadow for strokes keeps them out of layout, which matters when a
 * stroke weight animates.
 */
export function boxShadow(
  effects: Effect[],
  strokes: Paint[],
  strokeWeight: number,
  strokeAlign: 'INSIDE' | 'OUTSIDE' | 'CENTER',
): string {
  const parts: string[] = []

  for (const e of effects) {
    if (e.kind === 'drop-shadow') {
      parts.push(
        `${e.offset.x}px ${e.offset.y}px ${e.radius}px ${e.spread}px ${cssColor(e.color)}`,
      )
    } else if (e.kind === 'inner-shadow') {
      parts.push(
        `inset ${e.offset.x}px ${e.offset.y}px ${e.radius}px ${e.spread}px ${cssColor(e.color)}`,
      )
    }
  }

  if (strokeWeight > 0 && strokes.length) {
    const stroke = strokes.find((s) => s.kind === 'solid')
    if (stroke && stroke.kind === 'solid') {
      const color = withOpacity(stroke.color, stroke.opacity)
      if (strokeAlign === 'OUTSIDE') {
        parts.push(`0 0 0 ${strokeWeight}px ${color}`)
      } else if (strokeAlign === 'CENTER') {
        const half = strokeWeight / 2
        parts.push(`0 0 0 ${half}px ${color}`)
        parts.push(`inset 0 0 0 ${half}px ${color}`)
      } else {
        parts.push(`inset 0 0 0 ${strokeWeight}px ${color}`)
      }
    }
  }

  return parts.join(', ')
}

export function filterFor(effects: Effect[], blur: number): string {
  const parts: string[] = []
  for (const e of effects) {
    if (e.kind === 'layer-blur' && e.radius > 0) parts.push(`blur(${e.radius}px)`)
  }
  if (blur > 0.01) parts.push(`blur(${blur.toFixed(2)}px)`)
  return parts.join(' ')
}

export function backdropFilterFor(effects: Effect[]): string {
  const parts: string[] = []
  for (const e of effects) {
    if (e.kind === 'background-blur' && e.radius > 0) parts.push(`blur(${e.radius}px)`)
  }
  return parts.join(' ')
}
