/**
 * Colour interpolation in OKLab.
 *
 * Tweening colours in sRGB drags mid-transition values through desaturated
 * grey — blue to orange visibly passes through mud. OKLab is perceptually
 * uniform, so the midpoint reads as the colour a designer would have picked.
 * This is one of the biggest single quality wins in the whole morph.
 */

import type { RGBA } from './types'

export const TRANSPARENT: RGBA = { r: 0, g: 0, b: 0, a: 0 }

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
}

export interface OKLab {
  L: number
  a: number
  b: number
  alpha: number
}

export function rgbaToOklab(c: RGBA): OKLab {
  const r = srgbToLinear(c.r)
  const g = srgbToLinear(c.g)
  const b = srgbToLinear(c.b)

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b

  const l_ = Math.cbrt(l)
  const m_ = Math.cbrt(m)
  const s_ = Math.cbrt(s)

  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
    alpha: c.a,
  }
}

export function oklabToRgba(c: OKLab): RGBA {
  const l_ = c.L + 0.3963377774 * c.a + 0.2158037573 * c.b
  const m_ = c.L - 0.1055613458 * c.a - 0.0638541728 * c.b
  const s_ = c.L - 0.0894841775 * c.a - 1.291485548 * c.b

  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_

  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s

  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

  return {
    r: clamp01(linearToSrgb(r)),
    g: clamp01(linearToSrgb(g)),
    b: clamp01(linearToSrgb(b)),
    a: clamp01(c.alpha),
  }
}

/**
 * Interpolate two colours perceptually.
 *
 * Fully transparent endpoints carry no meaningful hue — Figma stores them as
 * transparent black. Interpolating toward that would fade every colour through
 * black before it disappears, which reads as a dark flash. So when one side is
 * transparent we hold the other side's hue and move only alpha.
 */
export function mixColor(from: RGBA, to: RGBA, t: number): RGBA {
  if (t <= 0) return from
  if (t >= 1) return to

  if (from.a === 0 && to.a === 0) return TRANSPARENT
  if (from.a === 0) return { r: to.r, g: to.g, b: to.b, a: to.a * t }
  if (to.a === 0) return { r: from.r, g: from.g, b: from.b, a: from.a * (1 - t) }

  const A = rgbaToOklab(from)
  const B = rgbaToOklab(to)

  return oklabToRgba({
    L: A.L + (B.L - A.L) * t,
    a: A.a + (B.a - A.a) * t,
    b: A.b + (B.b - A.b) * t,
    alpha: A.alpha + (B.alpha - A.alpha) * t,
  })
}

/** Perceptual distance, used by the layer matcher to score fill similarity. */
export function colorDistance(x: RGBA, y: RGBA): number {
  if (x.a === 0 && y.a === 0) return 0
  const A = rgbaToOklab(x)
  const B = rgbaToOklab(y)
  const dL = A.L - B.L
  const da = A.a - B.a
  const db = A.b - B.b
  const dAlpha = A.alpha - B.alpha
  return Math.sqrt(dL * dL + da * da + db * db + dAlpha * dAlpha)
}

export function cssColor(c: RGBA): string {
  const to255 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255)
  if (c.a >= 1) return `rgb(${to255(c.r)} ${to255(c.g)} ${to255(c.b)})`
  return `rgb(${to255(c.r)} ${to255(c.g)} ${to255(c.b)} / ${Number(c.a.toFixed(4))})`
}

/** Relative luminance, used to pick readable overlay chrome against a scene. */
export function luminance(c: RGBA): number {
  return (
    0.2126 * srgbToLinear(c.r) +
    0.7152 * srgbToLinear(c.g) +
    0.0722 * srgbToLinear(c.b)
  )
}
