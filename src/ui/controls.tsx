/**
 * Studio primitives.
 *
 * Native range inputs, checkboxes and colour inputs are all replaced here. The
 * native versions can't be styled to this system, and `<input type="color">`
 * hands the whole interaction to an OS dialog that ignores the design.
 */

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'

/* ------------------------------------------------------------------ layout */

/**
 * A titled group of controls, collapsible to its header.
 *
 * Collapsed, the header carries a summary of the section's current values, so a
 * shut section still answers "what is this set to" without being opened.
 *
 * Flat rather than a card: these already sit inside a panel, and a filled
 * container inside a filled container is the boxes-in-boxes tell.
 */
const AccordionContext = createContext<{
  openId: string | null
  setOpenId: (id: string | null) => void
} | null>(null)

/**
 * Exclusive group for collapsible `Section`s. Opening one closes the others
 * in this tree, so a settings rail stays one-open while navigating.
 */
export function Accordion({
  defaultOpen = null,
  children,
}: {
  defaultOpen?: string | null
  children: ReactNode
}) {
  const [openId, setOpenId] = useState<string | null>(defaultOpen)
  return (
    <AccordionContext.Provider value={{ openId, setOpenId }}>
      {children}
    </AccordionContext.Provider>
  )
}

export function Section({
  title,
  summary,
  defaultOpen = true,
  collapsible = true,
  children,
}: {
  title?: string
  /** One line of current values, shown while collapsed. */
  summary?: ReactNode
  defaultOpen?: boolean
  /** Set false for a section that should always be open and never a dropdown. */
  collapsible?: boolean
  children: ReactNode
}) {
  const accordion = useContext(AccordionContext)
  const exclusive = Boolean(accordion && title && collapsible)
  const ref = useRef<HTMLDetailsElement>(null)
  const open = exclusive ? accordion!.openId === title : defaultOpen

  useLayoutEffect(() => {
    if (!exclusive || !ref.current) return
    if (ref.current.open !== open) ref.current.open = open
  }, [exclusive, open])

  if (!title) return <section className="section">{children}</section>

  if (!collapsible) {
    return (
      <section className="section section--static">
        <div className="section__head">
          <span className="section__title">{title}</span>
          {summary != null ? <span className="section__summary num">{summary}</span> : null}
        </div>
        <div className="section__body">{children}</div>
      </section>
    )
  }

  return (
    <details
      ref={ref}
      className="section section--collapsible"
      open={open}
      onToggle={
        exclusive
          ? (event) => {
              if (event.currentTarget.open) accordion!.setOpenId(title)
              else if (accordion!.openId === title) accordion!.setOpenId(null)
            }
          : undefined
      }
    >
      <summary className="section__head">
        <span className="section__title">{title}</span>
        {summary != null ? <span className="section__summary num">{summary}</span> : null}
        <svg
          className="section__chevron"
          width="10"
          height="10"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 4.5 6 8l3.5-3.5" />
        </svg>
      </summary>
      <div className="section__body">{children}</div>
    </details>
  )
}

export function LabelRow({ label, meta }: { label: ReactNode; meta?: ReactNode }) {
  return (
    <div className="labelrow">
      <span>{label}</span>
      {meta != null ? <span className="meta">{meta}</span> : null}
    </div>
  )
}

export function Rows({ children }: { children: ReactNode }) {
  return <dl className="rows">{children}</dl>
}

export function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd className="num">{value}</dd>
    </div>
  )
}

const CHEVRON = (
  <svg
    className="disclosure__chevron"
    width="10"
    height="10"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2.5 4.5 6 8l3.5-3.5" />
  </svg>
)

export function Disclosure({
  label,
  children,
  tone,
}: {
  label: string
  children: ReactNode
  /**
   * `peer` is for a disclosure that belongs to the open section above it,
   * not to the collapsed rows below. Default stays quiet.
   */
  tone?: 'peer'
}) {
  return (
    <details className={tone === 'peer' ? 'disclosure disclosure--peer' : 'disclosure'}>
      <summary>
        <span className="disclosure__label">{label}</span>
        {CHEVRON}
      </summary>
      <div className="disclosure__body">{children}</div>
    </details>
  )
}

/* --------------------------------------------------------------- segmented */

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  onHover,
}: {
  options: { value: T; label: string; title?: string }[]
  value: T
  onChange: (value: T) => void
  label?: string
  /** Fires with the option under the pointer or keyboard focus, null on leave. */
  onHover?: (value: T | null) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null)

  // Measured from the active tab rather than computed as a fraction, so the
  // indicator stays exact when option labels differ in width. Recomputed on
  // resize because the panel is resizable and a stale offset would leave the
  // indicator detached from its tab.
  useLayoutEffect(() => {
    const container = ref.current
    if (!container) return

    const measure = () => {
      const active = container.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      if (active) setThumb({ left: active.offsetLeft, width: active.offsetWidth })
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [value, options])

  return (
    <div
      className="segmented"
      ref={ref}
      role="group"
      aria-label={label}
      onPointerEnter={() => onHover?.(value)}
      onPointerLeave={() => onHover?.(null)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        const index = options.findIndex((o) => o.value === value)
        const next = e.key === 'ArrowLeft' ? index - 1 : index + 1
        const clamped = Math.max(0, Math.min(options.length - 1, next))
        if (clamped !== index) onChange(options[clamped].value)
      }}
    >
      {thumb ? (
        <div
          className="segmented__thumb"
          style={{ transform: `translateX(${thumb.left}px)`, width: `${thumb.width}px` }}
        />
      ) : null}
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          aria-pressed={option.value === value}
          onPointerEnter={() => onHover?.(option.value)}
          onFocus={() => onHover?.(option.value)}
          onBlur={() => onHover?.(null)}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ slider */

/** Shared pointer-drag helper for track-style controls. */
function useTrackDrag(onValue: (ratio: number) => void) {
  const ref = useRef<HTMLDivElement>(null)

  const fromClientX = useCallback(
    (clientX: number) => {
      const el = ref.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      onValue(Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width))))
    },
    [onValue],
  )

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      fromClientX(e.clientX)
    },
    [fromClientX],
  )

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) fromClientX(e.clientX)
    },
    [fromClientX],
  )

  return { ref, onPointerDown, onPointerMove }
}

/** Furthest the row will deform, px. Beyond this the resistance is total. */
const MAX_STRETCH = 22
/** How quickly resistance builds. Larger is looser. */
const STRETCH_FALLOFF = 110

/**
 * Rubber band: overshoot maps to deformation on a decaying curve, so the row
 * gives easily at first and then refuses. A linear mapping would let the row
 * stretch without limit and stop reading as a physical material.
 */
function rubberBand(overshootPx: number): number {
  return MAX_STRETCH * (1 - Math.exp(-Math.abs(overshootPx) / STRETCH_FALLOFF))
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  ticks = 13,
  format,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  /** Tick dots across the row. Set to 0 to hide. */
  ticks?: number
  format?: (value: number) => string
  onChange: (value: number) => void
}) {
  const span = Math.max(1e-9, max - min)
  const ratio = Math.max(0, Math.min(1, (value - min) / span))

  const ref = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const draggingRef = useRef(false)
  /** Signed overshoot in px. Negative past the left edge, positive past right. */
  const [stretch, setStretch] = useState(0)

  const endDrag = useCallback(() => {
    draggingRef.current = false
    setDragging(false)
    setStretch(0)
  }, [])

  // If the pointer is released outside the element and capture never took, the
  // element's own pointerup never fires and the row would stay stretched.
  useEffect(() => {
    if (!dragging) return
    window.addEventListener('pointerup', endDrag)
    window.addEventListener('pointercancel', endDrag)
    return () => {
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointercancel', endDrag)
    }
  }, [dragging, endDrag])

  const quantize = useCallback(
    (raw: number) => {
      const snapped = Math.round(raw / step) * step
      // Re-round to the step's own precision; floating point otherwise leaves
      // values like 0.30000000000000004 that render badly in the readout.
      const decimals = (String(step).split('.')[1] ?? '').length
      return Number(Math.max(min, Math.min(max, snapped)).toFixed(decimals))
    },
    [step, min, max],
  )

  const apply = useCallback(
    (clientX: number) => {
      const el = ref.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const raw = (clientX - rect.left) / Math.max(1, rect.width)

      onChange(quantize(min + Math.max(0, Math.min(1, raw)) * span))

      // Past an edge the value has nowhere left to go, so the surplus travel
      // becomes deformation instead of being silently discarded.
      if (raw < 0) setStretch(-rubberBand(raw * rect.width))
      else if (raw > 1) setStretch(rubberBand((raw - 1) * rect.width))
      else setStretch(0)
    },
    [onChange, quantize, min, span],
  )

  const display =
    format?.(value) ?? (Number.isInteger(step) ? String(Math.round(value)) : value.toFixed(2))

  const tickDots = ticks > 1 ? Array.from({ length: ticks }, (_, i) => i / (ticks - 1)) : []

  const width = ref.current?.getBoundingClientRect().width ?? 1
  const amount = Math.abs(stretch) / Math.max(1, width)

  return (
    <div
      className="slider"
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={`${display}${unit}`}
      data-dragging={dragging ? 'true' : 'false'}
      style={{
        // Anchored to the opposite edge so the row grows *towards* the pointer.
        transformOrigin: stretch < 0 ? 'right center' : 'left center',
        // A touch of vertical squash sells it as one elastic body rather than
        // a box that simply got wider.
        transform: stretch
          ? `scaleX(${(1 + amount).toFixed(4)}) scaleY(${(1 - amount * 0.35).toFixed(4)})`
          : undefined,
      }}
      onPointerDown={(e) => {
        // Capture is an enhancement, not a precondition. It throws for any
        // pointer the element doesn't own, and letting that abort the handler
        // would leave the control completely dead rather than merely unable to
        // track the pointer outside its own bounds.
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          /* tracked via draggingRef instead */
        }
        draggingRef.current = true
        setDragging(true)
        apply(e.clientX)
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) apply(e.clientX)
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={(e) => {
        const big = step * 10
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault()
          onChange(quantize(value - (e.shiftKey ? big : step)))
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault()
          onChange(quantize(value + (e.shiftKey ? big : step)))
        } else if (e.key === 'Home') {
          e.preventDefault()
          onChange(min)
        } else if (e.key === 'End') {
          e.preventDefault()
          onChange(max)
        }
      }}
    >
      {/* Ticks paint first so the fill's backdrop-filter has something to blur.
          Above the fill they would simply cover it, and the glass would have no
          material to be made of. */}
      <div className="slider__ticks">
        {tickDots.map((t) => (
          <div key={t} className="slider__tick" style={{ left: `${t * 100}%` }} />
        ))}
      </div>
      <div className="slider__fill" style={{ width: `${ratio * 100}%` }} />
      <div className="slider__edge" style={{ left: `${ratio * 100}%` }} />
      <span className="slider__label">{label}</span>
      <span className="slider__value num">
        {display}
        {unit}
      </span>
    </div>
  )
}

/* ------------------------------------------------------------------ switch */

export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <div
      className="switch"
      role="switch"
      tabIndex={0}
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          onChange(!checked)
        }
      }}
    >
      <span>{label}</span>
      <span className="switch__control" />
    </div>
  )
}

/* ------------------------------------------------------------ colour field */

interface HSVA {
  h: number
  s: number
  v: number
  a: number
}

export function parseColor(input: string): HSVA {
  const hex = input.trim().replace('#', '')
  const expand = (s: string) => s.split('').map((c) => c + c).join('')
  const full =
    hex.length === 3 || hex.length === 4 ? expand(hex) : hex.length >= 6 ? hex : '000000'

  const r = parseInt(full.slice(0, 2), 16) / 255
  const g = parseInt(full.slice(2, 4), 16) / 255
  const b = parseInt(full.slice(4, 6), 16) / 255
  const a = full.length >= 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1

  if ([r, g, b].some((n) => Number.isNaN(n))) return { h: 0, s: 0, v: 0, a: 1 }

  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min

  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }

  return { h, s: max === 0 ? 0 : d / max, v: max, a: Number.isNaN(a) ? 1 : a }
}

export function toHex({ h, s, v, a }: HSVA): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1))
  }
  const to255 = (n: number) =>
    Math.round(Math.max(0, Math.min(1, n)) * 255)
      .toString(16)
      .padStart(2, '0')

  const base = `#${to255(f(5))}${to255(f(3))}${to255(f(1))}`
  return a >= 1 ? base : `${base}${to255(a)}`
}

const PRESETS = [
  '#0a0a0b', '#121214', '#1d1d21', '#3a3a42',
  '#6b6b74', '#a0a0a8', '#ededef', '#ffffff',
  '#fb5607', '#f0b352', '#62d4a0', '#6ea8fe',
  '#8f7bff', '#ff6b6b', '#0e1a2b', '#f7f7f8',
]

const PICKER_GAP = 6
const PICKER_PAD = 8

function pickerTabbables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])')]
}

function placePicker(trigger: HTMLElement, picker: HTMLElement) {
  const t = trigger.getBoundingClientRect()
  const height = picker.offsetHeight
  const width = t.width
  const vw = window.innerWidth
  const vh = window.innerHeight

  const left = Math.max(PICKER_PAD, Math.min(t.left, vw - width - PICKER_PAD))
  const below = t.bottom + PICKER_GAP
  const above = t.top - PICKER_GAP - height
  const fitsBelow = below + height <= vh - PICKER_PAD
  const fitsAbove = above >= PICKER_PAD
  const top = Math.max(
    PICKER_PAD,
    Math.min(fitsBelow || !fitsAbove ? below : above, vh - height - PICKER_PAD),
  )
  return { top, left, width }
}

export function ColorField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const pickerRef = useRef<HTMLDivElement>(null)
  const hsva = parseColor(value)

  const set = (patch: Partial<HSVA>) => onChange(toHex({ ...hsva, ...patch }))

  const inside = (node: Node | null) =>
    Boolean(node && (wrapRef.current?.contains(node) || pickerRef.current?.contains(node)))

  // The picker is portaled to body so section overflow and the sticky export
  // bar cannot clip it. Position is measured from the trigger on every scroll
  // and resize, and it flips above when there is no room below.
  const syncPos = useCallback(() => {
    const trigger = triggerRef.current
    const picker = pickerRef.current
    if (!trigger || !picker) return
    setPos(placePicker(trigger, picker))
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    syncPos()
    const frame = requestAnimationFrame(syncPos)
    window.addEventListener('resize', syncPos)
    document.addEventListener('scroll', syncPos, true)
    const ro = new ResizeObserver(syncPos)
    if (triggerRef.current) ro.observe(triggerRef.current)
    if (pickerRef.current) ro.observe(pickerRef.current)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', syncPos)
      document.removeEventListener('scroll', syncPos, true)
      ro.disconnect()
    }
  }, [open, syncPos])

  // Escape closes and returns focus to the trigger, and a click anywhere
  // outside dismisses. Both are table stakes for a popover and both are the
  // things most often missed.
  useEffect(() => {
    if (!open) return

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
        return
      }
      if (e.key !== 'Tab') return

      const trigger = triggerRef.current
      const picker = pickerRef.current
      if (!trigger || !picker) return
      const tabs = pickerTabbables(picker)
      const first = tabs[0]
      const last = tabs[tabs.length - 1]
      const active = document.activeElement

      // Portal breaks DOM order, so Tab has to be walked by hand: trigger to
      // the first control, last control back out (and dismiss), first control
      // back to the trigger.
      if (!e.shiftKey && active === trigger && first) {
        e.preventDefault()
        first.focus()
        return
      }
      if (e.shiftKey && active === first) {
        e.preventDefault()
        trigger.focus()
        return
      }
      if (!e.shiftKey && active === last) {
        e.preventDefault()
        setOpen(false)
        const after = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
          acceptNode(node) {
            const el = node as HTMLElement
            if (el === trigger || picker.contains(el)) return NodeFilter.FILTER_SKIP
            if (!el.matches('a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])')) {
              return NodeFilter.FILTER_SKIP
            }
            return NodeFilter.FILTER_ACCEPT
          },
        })
        after.currentNode = trigger
        const next = after.nextNode() as HTMLElement | null
        next?.focus()
      }
    }
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target as Node)) setOpen(false)
    }

    // Tabbing past the last preset should dismiss the popover, not leave it
    // hanging open behind the focus ring somewhere else on the page.
    const onFocusIn = (e: FocusEvent) => {
      if (!inside(e.target as Node)) setOpen(false)
    }

    document.addEventListener('keydown', onKey, true)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [open])

  const svRef = useRef<HTMLDivElement>(null)
  const onSvPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.type === 'pointermove' && !e.currentTarget.hasPointerCapture(e.pointerId)) return
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId)
    const rect = svRef.current!.getBoundingClientRect()
    set({
      s: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      v: 1 - Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    })
  }

  const hue = useTrackDrag((r) => set({ h: r * 360 }))
  const alpha = useTrackDrag((r) => set({ a: r }))

  const opaque = toHex({ ...hsva, a: 1 })

  return (
    <div className="field" ref={wrapRef}>
      <label htmlFor={`color-${label}`}>
        <span>{label}</span>
      </label>
      <button
        id={`color-${label}`}
        ref={triggerRef}
        type="button"
        className="swatchbtn"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span
          className="swatchbtn__chip"
          style={{ ['--chip' as string]: value }}
        />
        <span className="swatchbtn__value">{value}</span>
      </button>

      {open
        ? createPortal(
            <div
              className="picker"
              ref={pickerRef}
              role="dialog"
              aria-label={`${label} colour`}
              style={{
                top: pos?.top ?? 0,
                left: pos?.left ?? 0,
                width: pos?.width,
                visibility: pos ? 'visible' : 'hidden',
              }}
            >
              <div
                className="picker__sv"
                ref={svRef}
                onPointerDown={onSvPointer}
                onPointerMove={onSvPointer}
                style={{
                  background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsva.h} 100% 50%))`,
                }}
              >
                <div
                  className="picker__knob"
                  style={{
                    left: `${hsva.s * 100}%`,
                    top: `${(1 - hsva.v) * 100}%`,
                    background: opaque,
                  }}
                />
              </div>

              <div
                className="picker__strip"
                ref={hue.ref}
                onPointerDown={hue.onPointerDown}
                onPointerMove={hue.onPointerMove}
                style={{
                  background:
                    'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)',
                }}
              >
                <div
                  className="picker__knob"
                  style={{
                    left: `${(hsva.h / 360) * 100}%`,
                    top: '50%',
                    background: `hsl(${hsva.h} 100% 50%)`,
                  }}
                />
              </div>

              <div
                className="picker__strip"
                ref={alpha.ref}
                onPointerDown={alpha.onPointerDown}
                onPointerMove={alpha.onPointerMove}
              >
                <div className="picker__checker" />
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    borderRadius: 6,
                    background: `linear-gradient(to right, transparent, ${opaque})`,
                  }}
                />
                <div
                  className="picker__knob"
                  style={{ left: `${hsva.a * 100}%`, top: '50%', background: opaque }}
                />
              </div>

              {/* Spacing comes from the picker's flex gap, not from the child. */}
              <div>
                <input
                  className="input"
                  type="text"
                  spellCheck={false}
                  aria-label={`${label} hex value`}
                  value={value}
                  onChange={(e) => onChange(e.target.value)}
                />
              </div>

              <div className="picker__presets">
                {PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="picker__preset"
                    title={preset}
                    aria-label={preset}
                    style={{ background: preset }}
                    onClick={() => onChange(preset)}
                  />
                ))}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

/**
 * A readout you can type into.
 *
 * Numbers that are derived but adjustable sit awkwardly between "label" and
 * "input": rendering them as a field all the time turns a calm summary row into
 * a form, and rendering them as text hides that they're adjustable at all. This
 * stays text until you click it, then becomes an input with the bounds stated
 * rather than silently enforced.
 */
export function NumberField({
  value,
  min,
  max,
  step = 1,
  format,
  parse,
  unit,
  label,
  onChange,
}: {
  value: number
  min: number
  max: number
  step?: number
  /** Display form, e.g. 1240 -> "1.24s". */
  format: (value: number) => string
  /** Inverse of `format`. Returns null when the text isn't a number. */
  parse: (text: string) => number | null
  unit?: string
  label: string
  onChange: (value: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [invalid, setInvalid] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const begin = () => {
    setDraft(format(value))
    setInvalid(false)
    setEditing(true)
  }

  useEffect(() => {
    if (!editing) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [editing])

  const commit = () => {
    const parsed = parse(draft)
    if (parsed === null || Number.isNaN(parsed)) {
      // Rejecting silently would look like the field ate the input, so the
      // field stays open and marked until it's either valid or cancelled.
      setInvalid(true)
      return
    }
    onChange(Math.max(min, Math.min(max, parsed)))
    setEditing(false)
  }

  if (!editing) {
    return (
      <button type="button" className="numfield" onClick={begin} title={`Edit ${label}`}>
        <span className="num">{format(value)}</span>
      </button>
    )
  }

  return (
    <span className="numfield__edit">
      <input
        ref={inputRef}
        className={`input input--inline num${invalid ? ' input--invalid' : ''}`}
        value={draft}
        inputMode="decimal"
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={`${label}-bounds`}
        onChange={(e) => {
          setDraft(e.target.value)
          setInvalid(false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            setEditing(false)
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const parsed = parse(draft) ?? value
            const next = parsed + (e.key === 'ArrowUp' ? step : -step)
            setDraft(format(Math.max(min, Math.min(max, next))))
          }
        }}
        onBlur={commit}
      />
      <span className="numfield__bounds num" id={`${label}-bounds`}>
        {format(min)}
        {'–'}
        {format(max)}
        {unit ? ` ${unit}` : ''}
      </span>
    </span>
  )
}
