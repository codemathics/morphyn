/**
 * Easing and spring solvers.
 *
 * Every curve here is a pure function of normalized time. Nothing integrates
 * state frame-to-frame, which is what lets the exporter jump to an arbitrary
 * timestamp and get bit-identical output to the live preview. A numerically
 * integrated spring would drift the moment the frame cadence changed.
 */

export type EasingFn = (t: number) => number

const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t)

/**
 * Cubic bezier with fixed endpoints at (0,0) and (1,1), matching CSS.
 * Newton-Raphson with a bisection fallback for the near-vertical regions
 * where the derivative collapses.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): EasingFn {
  const A = (a: number, b: number) => 1 - 3 * b + 3 * a
  const B = (a: number, b: number) => 3 * b - 6 * a
  const C = (a: number) => 3 * a

  const calc = (t: number, a: number, b: number) =>
    ((A(a, b) * t + B(a, b)) * t + C(a)) * t
  const slope = (t: number, a: number, b: number) =>
    3 * A(a, b) * t * t + 2 * B(a, b) * t + C(a)

  return (x: number) => {
    x = clamp01(x)
    if (x1 === y1 && x2 === y2) return x // linear
    if (x === 0 || x === 1) return x

    let t = x
    for (let i = 0; i < 8; i++) {
      const currentX = calc(t, x1, x2) - x
      const d = slope(t, x1, x2)
      if (Math.abs(currentX) < 1e-7) return calc(t, y1, y2)
      if (Math.abs(d) < 1e-7) break
      t -= currentX / d
    }

    let lo = 0
    let hi = 1
    t = x
    for (let i = 0; i < 24; i++) {
      const currentX = calc(t, x1, x2)
      if (Math.abs(currentX - x) < 1e-7) break
      if (currentX > x) hi = t
      else lo = t
      t = (lo + hi) / 2
    }
    return calc(t, y1, y2)
  }
}

/**
 * Apple / Framer-style spring described by feel rather than physics.
 *
 * `bounce` 0 is critically damped (no overshoot), 0.2 is a gentle settle,
 * and above ~0.4 starts to read as toy-like. Solved in closed form so it is
 * seek-safe.
 */
export function spring(bounce = 0.2): EasingFn {
  const b = Math.max(-0.9, Math.min(0.95, bounce))
  // Normalized so the motion visually completes within t = 1.
  const omega = 2 * Math.PI
  const zeta = 1 - b

  if (Math.abs(zeta - 1) < 1e-4) {
    // Critically damped.
    return (t: number) => {
      t = clamp01(t)
      if (t >= 1) return 1
      return 1 - Math.exp(-omega * t) * (1 + omega * t)
    }
  }

  if (zeta < 1) {
    // Underdamped — overshoots and settles.
    const omegaD = omega * Math.sqrt(1 - zeta * zeta)
    return (t: number) => {
      t = clamp01(t)
      if (t >= 1) return 1
      const decay = Math.exp(-zeta * omega * t)
      return (
        1 -
        decay * (Math.cos(omegaD * t) + ((zeta * omega) / omegaD) * Math.sin(omegaD * t))
      )
    }
  }

  // Overdamped — sluggish, never overshoots.
  const r = omega * Math.sqrt(zeta * zeta - 1)
  const c1 = (zeta * omega + r) / (2 * r)
  const c2 = -(zeta * omega - r) / (2 * r)
  return (t: number) => {
    t = clamp01(t)
    if (t >= 1) return 1
    return 1 - (c1 * Math.exp((-zeta * omega + r) * t) + c2 * Math.exp((-zeta * omega - r) * t))
  }
}

/**
 * The named curve set.
 *
 * These are deliberately stronger than the CSS defaults. `ease-out` in CSS is
 * cubic-bezier(0, 0, 0.58, 1), which barely reads as eased at short durations.
 */
export const EASING = {
  linear: ((t: number) => clamp01(t)) as EasingFn,

  /** Entrances and exits. Almost all of its travel happens immediately. */
  out: cubicBezier(0.23, 1, 0.32, 1),
  /** A softer out, for large travel distances where the snap reads as violent. */
  outSoft: cubicBezier(0.16, 1, 0.3, 1),
  /** Moving and morphing between two known states. */
  inOut: cubicBezier(0.77, 0, 0.175, 1),
  /** The gentler in-out used for camera work, where symmetry matters more. */
  inOutSoft: cubicBezier(0.65, 0, 0.35, 1),
  /** Drawer/sheet feel — long tail, very fast head. */
  drawer: cubicBezier(0.32, 0.72, 0, 1),
  /** Colour and opacity only. */
  ease: cubicBezier(0.25, 0.1, 0.25, 1),
  /**
   * Steep S-curve that minimises time spent near the midpoint. Used for
   * foreground colour, where the midpoint between a dark and a light value is
   * exactly the value that disappears against a surface doing the opposite
   * journey. Linear dwells in [0.35, 0.65] for 30% of the duration; this does
   * it in roughly 8%.
   */
  snapThrough: cubicBezier(0.85, 0, 0.15, 1),

  springSubtle: spring(0.08),
  spring: spring(0.18),
  springLively: spring(0.32),
} satisfies Record<string, EasingFn>

export type EasingName = keyof typeof EASING

export function resolveEasing(name: EasingName | EasingFn): EasingFn {
  return typeof name === 'function' ? name : EASING[name]
}

/** Linear interpolation with the t clamp callers almost always want. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t)
}

/**
 * Normalized progress of a segment within a global timeline, clamped.
 * Returns 0 before the segment starts and 1 after it ends.
 */
export function progress(now: number, start: number, duration: number): number {
  if (duration <= 0) return now >= start ? 1 : 0
  return clamp01((now - start) / duration)
}
