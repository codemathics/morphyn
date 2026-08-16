/**
 * The export overlay.
 *
 * Rendering happens in a headless browser on the server, so the stage has
 * nothing to say for itself while it runs. The frame takes the job instead: the
 * artboard goes behind glass, a rim traces its exact silhouette as progress
 * accrues, and the count sits in front. When it lands, the frame celebrates
 * once and gets out of the way.
 *
 * The rim and the confetti are both driven by the frame's measured pixel size
 * rather than by percentages. Percentage transforms resolve against the moving
 * element's own box, not its container, and a square viewBox stretched over a
 * 16:9 frame scales x and y differently — either mistake turns a traced border
 * into loose floating segments.
 */

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

export type RenderStatus = 'pending' | 'rendering' | 'encoding' | 'done' | 'error' | 'cancelled'

export interface RenderOverlayProps {
  status: RenderStatus | null
  /** 0..1 */
  progress: number
  /**
   * Fallback corner radius. Normally unused: the overlay measures its parent's
   * actual radius instead, so the rim cannot drift out of agreement with the
   * frame the way a duplicated constant does.
   */
  radius?: number
  reducedMotion?: boolean
}

/** Half the rim stroke, so the trace sits fully inside the frame. */
const RIM_INSET = 1.5

/**
 * A rounded rectangle that *starts at top centre* and runs clockwise.
 *
 * The obvious approach — an SVG `<rect>` rotated -90deg to move the dash origin
 * — rotates the geometry itself, which on a non-square frame shears it. Writing
 * the path by hand puts the start point where it belongs with no transform.
 */
function ringPath(w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2))
  const cx = w / 2
  return [
    `M ${cx} 0`,
    `H ${w - rr}`,
    `A ${rr} ${rr} 0 0 1 ${w} ${rr}`,
    `V ${h - rr}`,
    `A ${rr} ${rr} 0 0 1 ${w - rr} ${h}`,
    `H ${rr}`,
    `A ${rr} ${rr} 0 0 1 0 ${h - rr}`,
    `V ${rr}`,
    `A ${rr} ${rr} 0 0 1 ${rr} 0`,
    'Z',
  ].join(' ')
}

/**
 * Measure the overlay so the rim and the burst work in real pixels, and take
 * the corner radius from the frame itself.
 *
 * The radius used to be passed in as a number. It was set to 14 while the stage
 * token moved to 24, so the rim drew a tighter corner than the frame and the
 * stroke visibly cut the curve. Reading it from the parent means the two can
 * never disagree again.
 */
function useBox(ref: React.RefObject<HTMLElement | null>, fallbackRadius: number) {
  const [box, setBox] = useState({ w: 0, h: 0, radius: fallbackRadius })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return

    const measure = () => {
      const host = el.parentElement
      const parsed = host ? parseFloat(getComputedStyle(host).borderTopLeftRadius) : NaN
      setBox({
        w: el.clientWidth,
        h: el.clientHeight,
        radius: Number.isFinite(parsed) ? parsed : fallbackRadius,
      })
    }

    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (el.parentElement) ro.observe(el.parentElement)
    return () => ro.disconnect()
  }, [ref, fallbackRadius])

  return box
}

/**
 * Ease the displayed number toward the real one.
 *
 * Server progress arrives in coarse jumps as batches of frames complete.
 * Printing those directly makes the counter lurch, which reads as stalling.
 */
function useCountUp(target: number, active: boolean): number {
  const [shown, setShown] = useState(0)
  const raf = useRef(0)
  const value = useRef(0)

  useEffect(() => {
    if (!active) {
      value.current = 0
      setShown(0)
      return
    }
    const tick = () => {
      const diff = target - value.current
      value.current += diff * 0.12
      if (Math.abs(diff) < 0.0005) value.current = target
      setShown(value.current)
      raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf.current)
  }, [target, active])

  return shown
}

/** A short, quiet two-note chime. Built inline so there is no asset to ship. */
function playChime() {
  try {
    const Ctor = window.AudioContext ?? (window as any).webkitAudioContext
    if (!Ctor) return
    const ctx = new Ctor()
    const now = ctx.currentTime
    for (const [freq, at] of [
      [880, 0],
      [1174.66, 0.09],
    ] as const) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, now + at)
      gain.gain.exponentialRampToValueAtTime(0.075, now + at + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.42)
      osc.connect(gain).connect(ctx.destination)
      osc.start(now + at)
      osc.stop(now + at + 0.45)
    }
    setTimeout(() => void ctx.close(), 900)
  } catch {
    /* audio is a garnish; never let it break the export */
  }
}

const EMOJI = ['🎉', '🎊', '🥳', '✨', '🎈']
const CONFETTI_COLORS = ['#7c5cf0', '#b9a2ff', '#62d4a0', '#f0b352', '#ff6b6b', '#ffffff']

interface Piece {
  id: number
  /** Final horizontal travel from centre, px. */
  tx: number
  /** Peak height above centre, px. */
  lift: number
  /** Distance below centre it ends up, px. */
  fall: number
  spin: number
  delay: number
  duration: number
  color: string
  emoji?: string
  size: number
}

/**
 * A burst, not a curtain.
 *
 * Pieces launch outward from the centre, arc over, and fall past the bottom
 * edge. Everything is in pixels derived from the measured frame, so the throw
 * scales with the stage instead of collapsing to a few pixels of travel.
 */
function buildBurst(w: number, h: number): Piece[] {
  const pieces: Piece[] = []
  const spread = Math.max(160, w * 0.42)
  const lift = Math.max(90, h * 0.3)

  for (let i = 0; i < 38; i++) {
    const angle = (Math.random() - 0.5) * Math.PI * 1.1
    pieces.push({
      id: i,
      tx: Math.sin(angle) * spread * (0.35 + Math.random() * 0.65),
      lift: lift * (0.45 + Math.random() * 0.55),
      fall: h * 0.62 + Math.random() * h * 0.3,
      spin: (Math.random() - 0.5) * 900,
      delay: Math.random() * 0.16,
      duration: 1.5 + Math.random() * 0.75,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      size: 5 + Math.random() * 5,
    })
  }

  for (let i = 0; i < 8; i++) {
    const angle = (Math.random() - 0.5) * Math.PI * 0.9
    pieces.push({
      id: 200 + i,
      tx: Math.sin(angle) * spread * 0.9,
      lift: lift * (0.6 + Math.random() * 0.5),
      fall: h * 0.55 + Math.random() * h * 0.25,
      spin: (Math.random() - 0.5) * 120,
      delay: 0.04 + Math.random() * 0.2,
      duration: 1.7 + Math.random() * 0.6,
      color: 'transparent',
      emoji: EMOJI[i % EMOJI.length],
      size: 18 + Math.random() * 8,
    })
  }

  return pieces
}

export const RenderOverlay = memo(function RenderOverlay({
  status,
  progress,
  radius = 0,
  reducedMotion = false,
}: RenderOverlayProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const box = useBox(hostRef, radius)

  const working = status === 'pending' || status === 'rendering' || status === 'encoding'
  const done = status === 'done'

  const shown = useCountUp(progress, working)
  const [celebrating, setCelebrating] = useState(false)

  const burst = useMemo(
    () => (celebrating && !reducedMotion && box.w ? buildBurst(box.w, box.h) : []),
    [celebrating, reducedMotion, box.w, box.h],
  )

  // Fire once on the transition into done, not on every re-render while done.
  const wasWorking = useRef(false)
  useEffect(() => {
    if (working) wasWorking.current = true
    if (!done || !wasWorking.current) return
    wasWorking.current = false

    let timer = 0
    const celebrate = () => {
      setCelebrating(true)
      playChime()
      timer = window.setTimeout(() => setCelebrating(false), 2400)
    }

    // Exports take a while, so it is normal to switch away and come back. A
    // celebration that ran against a hidden tab would be over before anyone
    // saw it — and browsers throttle timers in background tabs anyway, so it
    // would play back wrong even if you were looking. Hold it until the tab is
    // actually on screen.
    if (document.hidden) {
      const onVisible = () => {
        if (document.hidden) return
        document.removeEventListener('visibilitychange', onVisible)
        celebrate()
      }
      document.addEventListener('visibilitychange', onVisible)
      return () => {
        document.removeEventListener('visibilitychange', onVisible)
        window.clearTimeout(timer)
      }
    }

    celebrate()
    return () => window.clearTimeout(timer)
  }, [working, done])

  // The host stays mounted so its size is known before the burst is built;
  // measuring only once something is visible would give the first frame a
  // zero-width throw.
  const idle = !working && !celebrating

  const clamped = Math.max(0, Math.min(1, shown))
  const path =
    box.w > 0 ? ringPath(box.w - RIM_INSET * 2, box.h - RIM_INSET * 2, box.radius - RIM_INSET) : ''

  return (
    <div
      ref={hostRef}
      className="renderfx"
      data-idle={idle ? 'true' : 'false'}
      data-working={working ? 'true' : 'false'}
      aria-hidden="true"
    >
      {working ? (
        <>
          <div className="renderfx__glass" style={{ borderRadius: box.radius }} />

          {path ? (
            <svg
              className="renderfx__rim"
              viewBox={`0 0 ${box.w} ${box.h}`}
              width="100%"
              height="100%"
            >
              <g transform={`translate(${RIM_INSET} ${RIM_INSET})`}>
                <path d={path} className="renderfx__rimtrack" pathLength={1} />
                <path
                  d={path}
                  className="renderfx__rimfill"
                  pathLength={1}
                  strokeDasharray="1"
                  strokeDashoffset={1 - clamped}
                />
              </g>
            </svg>
          ) : null}

          <div className="renderfx__readout">
            <div className="renderfx__count">
              <span className="renderfx__pct num">{Math.round(clamped * 100)}</span>
              <span className="renderfx__unit">%</span>
            </div>
            <span className="renderfx__status">
              {status === 'encoding' ? 'Encoding' : 'Rendering frames'}
            </span>
          </div>
        </>
      ) : null}

      {celebrating ? (
        <>
          <div className="renderfx__glass renderfx__glass--out" style={{ borderRadius: box.radius }} />
          <div className="renderfx__success">
            <span className="renderfx__tick">
              <svg width="56" height="56" viewBox="0 0 56 56" fill="none" aria-hidden="true">
                <circle
                  cx="28"
                  cy="28"
                  r="26"
                  className="renderfx__tickring"
                  pathLength={1}
                  strokeDasharray="1"
                />
                <path
                  d="M17 28.6 24.4 36 39 20.6"
                  className="renderfx__tickmark"
                  pathLength={1}
                  strokeDasharray="1"
                />
              </svg>
            </span>
            <span className="renderfx__successlabel">Export complete</span>
          </div>

          <div className="renderfx__burst">
            {burst.map((p) => (
              <span
                key={p.id}
                className={p.emoji ? 'confetto confetto--emoji' : 'confetto'}
                style={{
                  width: p.emoji ? undefined : `${p.size}px`,
                  height: p.emoji ? undefined : `${p.size * 1.6}px`,
                  fontSize: p.emoji ? `${p.size}px` : undefined,
                  background: p.emoji ? undefined : p.color,
                  animationDelay: `${p.delay}s`,
                  animationDuration: `${p.duration}s`,
                  ['--tx' as string]: `${p.tx.toFixed(1)}px`,
                  ['--lift' as string]: `${p.lift.toFixed(1)}px`,
                  ['--fall' as string]: `${p.fall.toFixed(1)}px`,
                  ['--spin' as string]: `${p.spin.toFixed(0)}deg`,
                }}
              >
                {p.emoji}
              </span>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
})
