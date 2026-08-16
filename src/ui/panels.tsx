/**
 * Panel navigation.
 *
 * The edge between a panel and the stage does all the work, so there are no
 * close buttons cluttering the panel headers. The divider is the control: hover
 * and the hairline swells into a direction icon, click and the panel closes,
 * press and drag and it resizes. One target, three verbs, no chrome.
 *
 * While a panel is closed its rail behaves like a physical object. It leans
 * toward an approaching pointer and stretches as it reaches, so you feel the
 * target before you arrive at it. On contact it snaps home with a short
 * overshoot, then the panel unfolds out of the rail's own silhouette rather
 * than sliding in from off-screen as a separate object.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

export type PanelSide = 'left' | 'right'

/** Below this the contents would start wrapping, so the panel closes instead. */
export const MIN_PANEL_WIDTH = 248
export const MAX_PANEL_WIDTH = 460

/** Movement under this on a press reads as a click, not a drag. */
const DRAG_SLOP = 4

export interface PanelState {
  width: number
  collapsed: boolean
  peeking: boolean
  /** True whenever the panel occupies layout, i.e. docked and open. */
  docked: boolean
  setWidth: (width: number) => void
  collapse: () => void
  dock: () => void
  /** Open the peek now, cancelling any pending close. */
  requestPeek: () => void
  /** Close after a grace period, unless something re-requests first. */
  releasePeek: () => void
}

/** Covers the gap the pointer crosses between the rail and the panel edge. */
const PEEK_GRACE = 180

/**
 * How far past the panel's outer edge the keep-open column reaches: the 8px
 * gap, the 24px rail, and a little room to approach it from the stage side.
 */
const RAIL_REACH = 56

export function usePanel(initialWidth: number): PanelState {
  const [width, setWidth] = useState(initialWidth)
  const [collapsed, setCollapsed] = useState(false)
  const [peeking, setPeeking] = useState(false)

  // One timer for the whole panel, shared by the rail and the panel body.
  // Giving each hover region its own timer meant the rail's pending close
  // survived the pointer arriving on the panel, and shut it 180ms later.
  const graceTimer = useRef<number | undefined>(undefined)

  const requestPeek = useCallback(() => {
    window.clearTimeout(graceTimer.current)
    setPeeking(true)
  }, [])

  const releasePeek = useCallback(() => {
    window.clearTimeout(graceTimer.current)
    graceTimer.current = window.setTimeout(() => setPeeking(false), PEEK_GRACE)
  }, [])

  const collapse = useCallback(() => {
    window.clearTimeout(graceTimer.current)
    setCollapsed(true)
    setPeeking(false)
  }, [])

  const dock = useCallback(() => {
    window.clearTimeout(graceTimer.current)
    setCollapsed(false)
    setPeeking(false)
    // Reopen at a usable width; the drag that closed it left width at the floor.
    setWidth((w) => Math.max(w, initialWidth))
  }, [initialWidth])

  useEffect(() => () => window.clearTimeout(graceTimer.current), [])

  return {
    width,
    collapsed,
    peeking,
    docked: !collapsed,
    setWidth,
    collapse,
    dock,
    requestPeek,
    releasePeek,
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setReduced(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return reduced
}

/* ---------------------------------------------------------------- resizer */

/**
 * The divider between a panel and the stage.
 *
 * Click and drag are the same gesture until the pointer moves, so the two are
 * separated by distance rather than by two separate targets: under a few pixels
 * of travel it was a click and the panel closes, beyond that it was a drag and
 * the width follows. Resizing commits on pointer-up because collapsing
 * mid-drag would yank the layout out from under the pointer.
 */
export function Resizer({
  side,
  panel,
  ariaLabel,
}: {
  side: PanelSide
  panel: PanelState
  ariaLabel: string
}) {
  // Gesture state lives in refs, not state. A quick click fires pointerdown and
  // pointerup inside one React batch, so a state-driven guard would still read
  // "not pressing" on the way up and silently swallow the click.
  const gesture = useRef({ active: false, x: 0, width: 0, dragged: false, close: false })
  const [dragging, setDragging] = useState(false)
  const [wouldClose, setWouldClose] = useState(false)

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* capture is an optimisation; the window listeners below are the guarantee */
    }
    gesture.current = { active: true, x: e.clientX, width: panel.width, dragged: false, close: false }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current
    if (!g.active) return

    const delta = e.clientX - g.x
    if (!g.dragged && Math.abs(delta) < DRAG_SLOP) return

    if (!g.dragged) {
      g.dragged = true
      setDragging(true)
    }

    const raw = g.width + (side === 'left' ? delta : -delta)
    g.close = raw < MIN_PANEL_WIDTH * 0.82
    setWouldClose(g.close)
    panel.setWidth(Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, raw)))
  }

  const end = useCallback(() => {
    const g = gesture.current
    if (!g.active) return
    g.active = false

    // A press that never travelled is a click, and a click closes the panel.
    if (!g.dragged || g.close) panel.collapse()

    setDragging(false)
    setWouldClose(false)
  }, [panel])

  useEffect(() => {
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
  }, [end])

  return (
    <div
      className={`resizer resizer--${side}`}
      role="separator"
      aria-label={ariaLabel}
      aria-orientation="vertical"
      tabIndex={0}
      data-dragging={dragging ? 'true' : 'false'}
      data-would-close={wouldClose ? 'true' : 'false'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onKeyDown={(e) => {
        const stepBy = e.shiftKey ? 40 : 12
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          const dir = e.key === 'ArrowLeft' ? -1 : 1
          const next = panel.width + (side === 'left' ? dir : -dir) * stepBy
          if (next < MIN_PANEL_WIDTH) panel.collapse()
          else panel.setWidth(Math.min(MAX_PANEL_WIDTH, next))
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          panel.collapse()
        }
      }}
    >
      <span className="resizer__grip">
        <svg
          className="resizer__icon"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {/* Points the way the panel will travel when clicked. */}
          <path d={side === 'left' ? 'M7.5 2.5 4 6l3.5 3.5' : 'M4.5 2.5 8 6l-3.5 3.5'} />
        </svg>
      </span>
    </div>
  )
}

/* ------------------------------------------------------------------- rail */

/** Distance at which the rail starts noticing the pointer. */
const MAGNET_RADIUS = 140
const MAGNET_PULL = 0.34
const MAGNET_MAX_X = 15
const MAGNET_MAX_Y = 26

interface Magnetism {
  dx: number
  dy: number
  strength: number
}

const AT_REST: Magnetism = { dx: 0, dy: 0, strength: 0 }

/**
 * Lean the rail toward a nearby pointer.
 *
 * The rail's resting centre is derived from the viewport rather than measured,
 * because the element is already being transformed by this hook — reading its
 * box would feed its own displacement back in and it would drift away from the
 * pointer instead of toward it.
 */
function useMagnetism(side: PanelSide, active: boolean): Magnetism {
  const [pull, setPull] = useState<Magnetism>(AT_REST)
  const reduced = usePrefersReducedMotion()

  useEffect(() => {
    if (!active || reduced) {
      setPull(AT_REST)
      return
    }

    let frame = 0
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // Mirrors .rail's fixed offsets: 18px from the edge, 24px wide, centred.
        const cx = side === 'left' ? 18 + 12 : window.innerWidth - 18 - 12
        const cy = window.innerHeight / 2
        const dist = Math.hypot(e.clientX - cx, e.clientY - cy)

        if (dist > MAGNET_RADIUS) {
          setPull((p) => (p.strength === 0 ? p : AT_REST))
          return
        }

        // Squared falloff: barely reacts at the edge of the field, then commits
        // as you close in. Linear falloff reads as drifting rather than pulling.
        const t = 1 - dist / MAGNET_RADIUS
        const strength = t * t
        const clamp = (v: number, max: number) => Math.max(-max, Math.min(max, v))

        setPull({
          dx: clamp((e.clientX - cx) * MAGNET_PULL * strength, MAGNET_MAX_X),
          dy: clamp((e.clientY - cy) * MAGNET_PULL * strength, MAGNET_MAX_Y),
          strength,
        })
      })
    }

    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      cancelAnimationFrame(frame)
    }
  }, [side, active, reduced])

  return pull
}

/**
 * The edge rail shown while a panel is closed.
 *
 * Hover unfolds the panel, click docks it. The unfold has to survive the
 * pointer travelling from the rail onto the panel, so both share one hover
 * region and closing is deferred by a grace period rather than firing on the
 * first pointerleave.
 */
export function PanelRail({
  side,
  panel,
  label,
}: {
  side: PanelSide
  panel: PanelState
  label: string
}) {
  const pull = useMagnetism(side, panel.collapsed && !panel.peeking)

  // Stretching toward the stage means growing away from the screen edge, so the
  // anchored side is whichever one faces out.
  const stretch = pull.strength
  // Peeking parks the rail against the panel's inner edge, where it becomes the
  // dock button. Hiding it there was the bug: the panel would open with nothing
  // to click, and moving toward where the rail used to be dismissed it.
  const parked = panel.peeking
    ? `${side === 'left' ? '' : '-'}${panel.width}px`
    : `${pull.dx.toFixed(2)}px`

  const transform = panel.peeking
    ? `translateY(-50%) translate3d(${parked}, 0, 0)`
    : `translateY(-50%) translate3d(${parked}, ${pull.dy.toFixed(2)}px, 0)` +
      ` scaleX(${(1 + stretch * 0.3).toFixed(4)}) scaleY(${(1 - stretch * 0.08).toFixed(4)})`

  return (
    <>
      {/*
        A full-height hover strip along the rail's column.
        
        The rail is a 24x76 target, so keeping the panel open meant keeping the
        pointer inside 76px of vertical travel — drift above or below it and the
        grace period expired. This widens the *keep-open* region to the whole
        edge without widening the *click* target: the strip only requests and
        releases the peek, and the button above it still owns docking. Hovering
        anywhere on the edge holds the panel; committing to it stays deliberate.
      */}
      <div
        className={`rail__zone rail__zone--${side}`}
        aria-hidden="true"
        data-open={panel.peeking ? 'true' : 'false'}
        /*
         * Anchored at the screen edge and *grown* leftward while peeking, never
         * translated. Moving it would slide it out from under the pointer,
         * which is precisely what made the panel feel like it shut the moment
         * you drifted.
         *
         * Grown, it spans the rail's own column, the gap, and the panel — so
         * approaching the icon from the stage side keeps the peek alive the
         * whole way instead of only once you land on the 24x76 button.
         */
        style={{
          ['--panel-w' as string]: `${panel.width}px`,
          width: panel.peeking ? `${panel.width + RAIL_REACH}px` : undefined,
        }}
        onPointerEnter={panel.requestPeek}
        onPointerLeave={panel.releasePeek}
      />
      <button
        type="button"
        className={`rail rail--${side}`}
        aria-label={
          panel.peeking ? `Keep the ${label} panel open` : `${label} panel: hover to open, click to dock`
        }
        aria-expanded={panel.peeking}
        data-pulled={stretch > 0.01 ? 'true' : 'false'}
        data-open={panel.peeking ? 'true' : 'false'}
        title={panel.peeking ? 'Dock this panel' : undefined}
        style={{ transform, ['--panel-w' as string]: `${panel.width}px` }}
        onPointerEnter={panel.requestPeek}
        onPointerLeave={panel.releasePeek}
        onFocus={panel.requestPeek}
        onBlur={panel.releasePeek}
        onClick={panel.dock}
      >
        <span className="rail__glyph" aria-hidden="true" />
        {/* Only meaningful once the panel is open: clicking pins it into layout. */}
        <svg
          className="rail__dock"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={side === 'left' ? 'M4.5 2.5 8 6l-3.5 3.5' : 'M7.5 2.5 4 6l3.5 3.5'} />
        </svg>
      </button>
    </>
  )
}

/** Hover handlers for the floating panel, so the unfold survives the pointer move. */
export function usePeekHandlers(panel: PanelState) {
  return {
    onPointerEnter: () => {
      if (panel.collapsed) panel.requestPeek()
    },
    onPointerLeave: panel.releasePeek,
  }
}
