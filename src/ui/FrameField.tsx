import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { readFrameLink } from '../figmaLink'

const RIM_CLICKS_KEY = 'morphyn:before-rim-clicks'
const RIM_CLICK_CAP = 2

function readRimClicks(): number {
  try {
    const n = Number.parseInt(localStorage.getItem(RIM_CLICKS_KEY) ?? '0', 10)
    return Number.isFinite(n) && n > 0 ? Math.min(n, RIM_CLICK_CAP) : 0
  } catch {
    return 0
  }
}

function writeRimClicks(n: number) {
  try {
    localStorage.setItem(RIM_CLICKS_KEY, String(n))
  } catch {
    /* remembering the cap is optional */
  }
}

/**
 * Soft comet on the before-field path.
 *
 * Dash lengths are pixels of the measured perimeter. CSS stroke-dasharray
 * ignores pathLength, so a 34/66 pair became a 34px repeating block.
 * Layout size (offsetWidth) is used, never getBoundingClientRect: a parent
 * scale would shrink the path and leave the right cap empty.
 *
 * Layers share one leading edge. The longest is the faint tail, the shortest
 * is the bright head, so both ends dissolve instead of snapping off.
 */
const RIM_LAYERS = [
  { dash: 34, opacity: 0.07 },
  { dash: 26, opacity: 0.12 },
  { dash: 19, opacity: 0.2 },
  { dash: 13, opacity: 0.34 },
  { dash: 8, opacity: 0.52 },
  { dash: 4.4, opacity: 0.74 },
  { dash: 2.2, opacity: 0.92 },
  { dash: 1, opacity: 1 },
] as const

const RIM_TAIL = RIM_LAYERS[0].dash

function FieldRim() {
  const svgRef = useRef<SVGSVGElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0, r: 12, len: 0 })

  useLayoutEffect(() => {
    const shell = svgRef.current?.parentElement
    if (!shell) return
    const read = () => {
      const input = shell.querySelector('input')
      const node = input ?? shell
      const radius = Number.parseFloat(getComputedStyle(node).borderRadius) || 12
      const stroke =
        Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue('--rim-stroke'),
        ) || 1.5
      const w = node.offsetWidth
      const h = node.offsetHeight
      const r = Math.min(radius, w / 2, h / 2)
      const pad = stroke / 2
      const rw = Math.max(0, w - stroke)
      const rh = Math.max(0, h - stroke)
      const rr = Math.max(0, r - pad)
      const len = 2 * (rw - 2 * rr) + 2 * (rh - 2 * rr) + 2 * Math.PI * rr
      setBox({ w, h, r, len })
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(shell)
    if (shell.parentElement) ro.observe(shell.parentElement)
    return () => ro.disconnect()
  }, [])

  const stroke =
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--rim-stroke'),
    ) || 1.5
  const pad = stroke / 2
  return (
    <svg
      ref={svgRef}
      className="field__rim"
      viewBox={box.w > 4 ? `0 0 ${box.w} ${box.h}` : undefined}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {box.w > 4 && box.len > 0
        ? RIM_LAYERS.map((layer, i) => (
            <rect
              key={i}
              className="field__rim-stroke"
              x={pad}
              y={pad}
              width={Math.max(0, box.w - stroke)}
              height={Math.max(0, box.h - stroke)}
              rx={Math.max(0, box.r - pad)}
              ry={Math.max(0, box.r - pad)}
              style={
                {
                  '--rim-len': `${box.len}`,
                  '--rim-bead': `${(layer.dash / 100) * box.len}`,
                  '--rim-gap': `${box.len - (layer.dash / 100) * box.len}`,
                  '--rim-inset': `${((layer.dash - RIM_TAIL) / 100) * box.len}`,
                  '--rim-opacity': `${layer.opacity}`,
                } as CSSProperties
              }
            />
          ))
        : null}
    </svg>
  )
}

/**
 * One frame link, with the state of what has been pasted into it.
 *
 * The problem is reported on blur and on paste, never on every keystroke: a
 * field that calls you wrong after one character is hostile, and a link is only
 * ever meaningful once it is whole. Typing clears the message again, so
 * correcting a link is not done under a standing red line.
 *
 * `invite` is the first-run "start here" rim. It lives on the before field
 * only. Two engagements on this origin retire it for good.
 */
export function FrameField({
  id,
  label,
  placeholder,
  value,
  settled,
  invite,
  onChange,
}: {
  id: string
  label: string
  placeholder: string
  value: string
  /** True when the value arrived whole, e.g. restored across a sign-in. */
  settled: boolean
  /** Soft animated rim while empty and idle. Before field only. */
  invite?: boolean
  onChange: (value: string) => void
}) {
  const [touched, setTouched] = useState(settled)
  const [focused, setFocused] = useState(false)
  const [rimClicks, setRimClicks] = useState(() => (invite ? readRimClicks() : 0))
  const engaged = useRef(false)
  // Paste fires before the change it causes, so the flag has to survive one
  // event for the change handler to tell a paste from a keystroke.
  const pasted = useRef(false)

  const link = readFrameLink(value)
  const problem = touched && link.state === 'problem' ? link : null
  const noteId = `${id}-note`
  const rimSpent = Boolean(invite) && rimClicks >= RIM_CLICK_CAP
  const inviting = Boolean(invite) && !rimSpent && !focused && link.state !== 'ok'

  const markEngage = () => {
    if (!invite || engaged.current || rimClicks >= RIM_CLICK_CAP) return
    engaged.current = true
    const next = rimClicks + 1
    writeRimClicks(next)
    setRimClicks(next)
  }

  return (
    <div className={`field${inviting ? ' field--invite' : ''}`}>
      <label htmlFor={id}>
        {label}
        {link.state === 'ok' ? <span className="value num">{link.nodeId}</span> : null}
      </label>
      <div className="field__shell">
        {invite && !rimSpent ? <FieldRim /> : null}
        <input
          id={id}
          className="input"
          // Not type="url". Native constraint validation blocked the submit for
          // anything unparseable and reported it in Chrome's own bubble, so the
          // studio never saw the attempt and never got to say anything itself.
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          data-tone={problem ? problem.tone : undefined}
          aria-invalid={problem?.tone === 'error' || undefined}
          aria-describedby={problem ? noteId : undefined}
          onChange={(e) => {
            onChange(e.target.value)
            setTouched(pasted.current)
            pasted.current = false
          }}
          onPaste={() => {
            pasted.current = true
          }}
          onPointerDown={markEngage}
          onFocus={() => {
            setFocused(true)
            markEngage()
          }}
          onBlur={() => {
            setFocused(false)
            engaged.current = false
            setTouched(true)
          }}
        />
      </div>
      {problem ? (
        <p className="field__note" id={noteId} data-tone={problem.tone}>
          {problem.message}
        </p>
      ) : null}
    </div>
  )
}
