/**
 * SVG path interpolation.
 *
 * Arbitrary path morphing needs point correspondence and is a research problem.
 * But a huge share of real icon changes — a chevron rotating, a rounded square
 * tightening, a stroke thickening — produce paths with an identical command
 * structure. When that holds we can tween the numbers directly and get a true
 * shape morph instead of a crossfade. When it doesn't, we say so and the caller
 * falls back to crossfading, which is the honest thing to do.
 */

interface PathCommand {
  code: string
  args: number[]
}

const ARG_COUNT: Record<string, number> = {
  M: 2, L: 2, T: 2,
  H: 1, V: 1,
  C: 6, S: 4, Q: 4,
  A: 7,
  Z: 0,
}

export function parsePath(d: string): PathCommand[] | null {
  const commands: PathCommand[] = []
  // Split into a command letter followed by its numeric arguments.
  const tokens = d.match(/[a-zA-Z][^a-zA-Z]*/g)
  if (!tokens) return null

  for (const token of tokens) {
    const code = token[0]
    const upper = code.toUpperCase()
    const expected = ARG_COUNT[upper]
    if (expected === undefined) return null

    const nums = (token.slice(1).match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number)
    if (nums.some((n) => !Number.isFinite(n))) return null

    if (expected === 0) {
      commands.push({ code, args: [] })
      continue
    }
    if (nums.length === 0 || nums.length % expected !== 0) return null

    // A repeated argument run is an implicit repeat of the command, except
    // that a repeated M continues as an L (per the SVG spec).
    for (let i = 0; i < nums.length; i += expected) {
      const isRepeat = i > 0
      let effective = code
      if (isRepeat && upper === 'M') effective = code === 'M' ? 'L' : 'l'
      commands.push({ code: effective, args: nums.slice(i, i + expected) })
    }
  }

  return commands.length ? commands : null
}

function sameStructure(a: PathCommand[], b: PathCommand[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].code !== b[i].code) return false
    if (a[i].args.length !== b[i].args.length) return false
  }
  return true
}

function serialize(commands: PathCommand[]): string {
  return commands
    .map((c) =>
      c.args.length ? `${c.code}${c.args.map((n) => Number(n.toFixed(3))).join(' ')}` : c.code,
    )
    .join('')
}

export interface PathMorph {
  /** True when the two paths tween properly rather than crossfade. */
  interpolable: boolean
  at: (t: number) => string
}

/**
 * Build an interpolator between two path strings, both expressed in the same
 * coordinate space. Callers should normalize node-local paths into a shared
 * unit box first, otherwise a resized icon will appear to shrink twice.
 */
export function morphPath(fromD: string, toD: string): PathMorph {
  if (fromD === toD) {
    return { interpolable: true, at: () => fromD }
  }

  const a = parsePath(fromD)
  const b = parsePath(toD)

  if (!a || !b || !sameStructure(a, b)) {
    return { interpolable: false, at: (t: number) => (t < 0.5 ? fromD : toD) }
  }

  // Arc flags are booleans; interpolating them produces invalid paths, so they
  // switch at the midpoint instead.
  const isFlagIndex = (code: string, index: number) =>
    code.toUpperCase() === 'A' && (index === 3 || index === 4)

  return {
    interpolable: true,
    at: (t: number) => {
      if (t <= 0) return fromD
      if (t >= 1) return toD
      const out: PathCommand[] = a.map((cmd, i) => ({
        code: cmd.code,
        args: cmd.args.map((value, j) => {
          const target = b[i].args[j]
          if (isFlagIndex(cmd.code, j)) return t < 0.5 ? value : target
          return value + (target - value) * t
        }),
      }))
      return serialize(out)
    },
  }
}

/**
 * Scale a node-local path so it fits a unit box, letting the element's own box
 * animation drive the size. Without this, a vector inside a resizing container
 * gets scaled by both the container and its own geometry.
 */
export function scalePath(d: string, sx: number, sy: number): string {
  if (sx === 1 && sy === 1) return d
  const commands = parsePath(d)
  if (!commands) return d

  const out = commands.map((cmd) => {
    const upper = cmd.code.toUpperCase()
    const args = [...cmd.args]
    if (upper === 'H') args[0] *= sx
    else if (upper === 'V') args[0] *= sy
    else if (upper === 'A') {
      args[0] *= sx
      args[1] *= sy
      args[5] *= sx
      args[6] *= sy
    } else {
      for (let i = 0; i < args.length; i++) args[i] *= i % 2 === 0 ? sx : sy
    }
    return { code: cmd.code, args }
  })

  return serialize(out)
}
