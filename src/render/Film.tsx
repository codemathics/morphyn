/**
 * The composed shot.
 *
 * Preview and export render this exact component at the exact same time value.
 * Anything that lives only in the preview is a lie you discover at export, so
 * the studio chrome sits strictly outside this boundary.
 */

import { memo, useMemo } from 'react'
import type { CSSProperties } from 'react'
import { cssColor, luminance } from '../engine/color'
import { EASING } from '../engine/easing'
import { sampleLoop, type Frame, type LoopedTimeline } from '../engine/timeline'
import type { Timeline } from '../engine/choreograph'
import type { RGBA } from '../engine/types'
import { Stage } from './Stage'

export type FilmFormat = '16:9' | '1:1' | '9:16'

export const FORMATS: Record<FilmFormat, { label: string; ratio: number; hint: string }> = {
  '16:9': { label: '16:9', ratio: 16 / 9, hint: 'Landscape. X, Slack, decks.' },
  '1:1': { label: '1:1', ratio: 1, hint: 'Square. Feed posts.' },
  '9:16': { label: '9:16', ratio: 9 / 16, hint: 'Vertical. Reels and stories.' },
}

export interface FilmConfig {
  format: FilmFormat
  /** Long edge in px. 1080 for HD, 2160 for 4K. */
  resolution: number
  /** Fraction of the smaller canvas edge kept as breathing room. */
  padding: number
  background: string
  /** Rounds and lifts the artboard off the backdrop. */
  cardRadius: number
  shadow: boolean
  /** 0..1. Scales both the spread and the opacity of the artboard's shadow. */
  shadowAmount: number
  showLabels: boolean
  labelBefore: string
  labelAfter: string
  labelColor: string
  labelSize: number
  showProgress: boolean
}

export const DEFAULT_FILM: FilmConfig = {
  format: '1:1',
  resolution: 1080,
  padding: 0.075,
  background: '#0b0b0d',
  cardRadius: 14,
  shadow: true,
  shadowAmount: 0.55,
  showLabels: true,
  labelBefore: 'Before',
  labelAfter: 'After',
  labelColor: '#ffffff9e',
  labelSize: 15,
  showProgress: false,
}

export function filmSize(config: FilmConfig): { width: number; height: number } {
  const ratio = FORMATS[config.format].ratio
  if (ratio >= 1) {
    const width = Math.round(config.resolution * ratio)
    return { width: width % 2 ? width + 1 : width, height: config.resolution }
  }
  const height = Math.round(config.resolution / ratio)
  return { width: config.resolution, height: height % 2 ? height + 1 : height }
}

/**
 * Fit is computed once from the largest of the two scenes, never per frame.
 * Deriving it from the current frame would make the artboard breathe as its
 * own dimensions animate — a wobble that's hard to name but impossible to
 * unsee once you've noticed it.
 */
export function computeFit(timeline: Timeline, config: FilmConfig): number {
  const { width, height } = filmSize(config)
  const pad = Math.min(width, height) * config.padding
  const availableW = Math.max(1, width - pad * 2)
  const availableH = Math.max(1, height - pad * 2)

  const sceneW = Math.max(timeline.before.width, timeline.after.width)
  const sceneH = Math.max(timeline.before.height, timeline.after.height)
  if (!sceneW || !sceneH) return 1

  return Math.min(availableW / sceneW, availableH / sceneH)
}

function Label({ frame, config }: { frame: Frame; config: FilmConfig }) {
  // The label swaps decisively around the midpoint rather than lingering in a
  // half-faded state, which would read as indecision rather than a transition.
  const t = EASING.inOut(Math.min(1, Math.max(0, (frame.progress - 0.3) / 0.4)))

  // On a loop's return leg the clip runs after -> before, so the names have to
  // run the same way. Left alone, the loop would announce "After" twice and
  // "Before" never, which is the opposite of what the viewer is watching.
  const leaving = frame.reversed ? config.labelAfter : config.labelBefore
  const arriving = frame.reversed ? config.labelBefore : config.labelAfter

  const base: CSSProperties = {
    position: 'absolute',
    fontFamily: '"Inter", system-ui, sans-serif',
    fontSize: `${config.labelSize}px`,
    fontWeight: 500,
    letterSpacing: '-0.01em',
    lineHeight: 1,
    color: config.labelColor,
    whiteSpace: 'nowrap',
  }

  return (
    <div
      style={{
        position: 'absolute',
        left: '50%',
        bottom: '4.2%',
        transform: 'translateX(-50%)',
        height: `${config.labelSize + 6}px`,
        display: 'flex',
        alignItems: 'center',
      }}
    >
      <span
        style={{
          ...base,
          opacity: 1 - t,
          transform: `translateY(${(-5 * t).toFixed(2)}px)`,
          filter: t > 0 && t < 1 ? `blur(${(3 * t).toFixed(2)}px)` : undefined,
        }}
      >
        {leaving}
      </span>
      <span
        style={{
          ...base,
          opacity: t,
          transform: `translateY(${(5 * (1 - t)).toFixed(2)}px)`,
          filter: t > 0 && t < 1 ? `blur(${(3 * (1 - t)).toFixed(2)}px)` : undefined,
        }}
      >
        {arriving}
      </span>
    </div>
  )
}

/**
 * The backdrop as the exporter will actually paint it.
 *
 * config.background is whatever the colour field produced: #rgb, #rgba, #rrggbb
 * or #rrggbbaa. A translucent one is flattened over black rather than over the
 * studio surface, because black is what sits behind it on the route that matters
 * here: /render sets body.render-host to #000 and the exporter screenshots the
 * page, so that is the colour the video is composited against.
 */
function backdropColor(background: string): RGBA {
  const raw = background.trim().replace('#', '')
  const full =
    raw.length === 3 || raw.length === 4
      ? raw.split('').map((c) => c + c).join('')
      : raw
  const chan = (i: number) => {
    const v = parseInt(full.slice(i, i + 2), 16)
    return Number.isNaN(v) ? 0 : v / 255
  }
  const alpha = full.length >= 8 ? chan(6) : 1
  return { r: chan(0) * alpha, g: chan(2) * alpha, b: chan(4) * alpha, a: 1 }
}

/** What the hairline aims for. See progressHairline. */
const HAIRLINE_CONTRAST = 2

/**
 * A progress hairline that survives the backdrop it is burned over.
 *
 * It was hardcoded white at 24%, which measures 2.07:1 on the default backdrop
 * and 1.02:1 on a near-white one, so it left the studio in every export of a
 * light design. Adapting to the studio theme would not fix that: exports render
 * through /render, which has no theme at all, and a light frame exported from a
 * dark studio would still ship an invisible line. The only thing beneath this
 * element is the film canvas's own background, so that is what it keys off.
 *
 * An overlay with alpha rather than one precomputed opaque colour, because the
 * artboard's drop shadow darkens the backdrop near the bottom edge at low
 * padding: an overlay composites against whatever is genuinely there and holds
 * its ratio, where an opaque value derived from config.background alone drifts.
 *
 * mix-blend-mode was the CSS-only candidate and it fails exactly where this has
 * to work. `difference` against mid grey returns mid grey, which measures 1.01:1
 * on a #808080 backdrop; stacking a light line over a dark one holds contrast
 * everywhere but doubles the hairline's weight and paints a black line into
 * every light export. Neither is worth the two lines of arithmetic below.
 *
 * The target is 2:1, which is what white at 24% already measured on the default
 * backdrop, so the dark case this was tuned for keeps the weight it had: on
 * #0b0b0d the solver lands on white at 23%.
 */
function progressHairline(background: string): string {
  const bg = backdropColor(background)
  const L = luminance(bg)

  /*
   * Which direction has room. Solving 1.05 / (L + 0.05) = (L + 0.05) / 0.05 for
   * the luminance where white and black are equally far away gives 0.179, so
   * below that the line lightens and above it the line darkens.
   */
  const lighten = L < 0.179
  const want = lighten
    ? HAIRLINE_CONTRAST * (L + 0.05) - 0.05
    : (L + 0.05) / HAIRLINE_CONTRAST - 0.05

  // Composited luminance is monotonic in alpha, so a dozen halvings land within
  // a rounding error of the target without needing a per-channel solution.
  const at = (a: number) =>
    luminance(
      lighten
        ? { r: a + (1 - a) * bg.r, g: a + (1 - a) * bg.g, b: a + (1 - a) * bg.b, a: 1 }
        : { r: (1 - a) * bg.r, g: (1 - a) * bg.g, b: (1 - a) * bg.b, a: 1 },
    )

  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    const reached = lighten ? at(mid) >= want : at(mid) <= want
    if (reached) hi = mid
    else lo = mid
  }

  const alpha = Number(hi.toFixed(3))
  return cssColor({ r: lighten ? 1 : 0, g: lighten ? 1 : 0, b: lighten ? 1 : 0, a: alpha })
}

export interface FilmProps {
  loop: LoopedTimeline
  time: number
  config: FilmConfig
  /** Scales the whole canvas down for on-screen preview. */
  displayScale?: number
  disableCamera?: boolean
}

export const Film = memo(function Film({
  loop,
  time,
  config,
  displayScale = 1,
  disableCamera = false,
}: FilmProps) {
  const { width, height } = useMemo(() => filmSize(config), [config])
  const fit = useMemo(() => computeFit(loop.forward, config), [loop.forward, config])
  const frame = useMemo(() => sampleLoop(loop, time), [loop, time])
  const hairline = useMemo(() => progressHairline(config.background), [config.background])

  return (
    <div
      data-film-canvas=""
      style={{
        width: `${width}px`,
        height: `${height}px`,
        background: config.background,
        position: 'relative',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        transform: displayScale !== 1 ? `scale(${displayScale})` : undefined,
        transformOrigin: 'top left',
        // Keeps subpixel text rendering consistent between preview and export.
        WebkitFontSmoothing: 'antialiased',
      }}
    >
      {/* The Stage is the artboard. It sizes and rounds itself, so there is no
          wrapper card between it and the backdrop. */}
      <Stage
        frame={frame}
        fit={fit}
        disableCamera={disableCamera}
        cardRadius={config.cardRadius}
        shadow={config.shadow}
        shadowAmount={config.shadowAmount}
      />

      {config.showLabels ? <Label frame={frame} config={config} /> : null}

      {config.showProgress ? (
        <div
          style={{
            position: 'absolute',
            left: 0,
            bottom: 0,
            height: '2px',
            width: `${(time / Math.max(1, loop.duration)) * 100}%`,
            background: hairline,
          }}
        />
      ) : null}
    </div>
  )
})
