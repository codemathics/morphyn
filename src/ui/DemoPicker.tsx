/**
 * Demo sample choices. They stay off the empty state until Watch the demo
 * is hovered, then stagger in. A compact dock does the same job while a
 * sample is already playing.
 */

import { useState, type CSSProperties } from 'react'
import type { DemoSample } from '../engine/demo'
import { asset } from '../base'

const SAMPLES: {
  id: DemoSample
  label: string
  hint: string
}[] = [
  { id: 'logos', label: 'Logos', hint: 'icon to icon' },
  { id: 'billing', label: 'Product', hint: 'a ui redesign' },
]

function SampleThumb({ id }: { id: DemoSample }) {
  if (id === 'logos') {
    return (
      <span className="demo-choice__thumb" aria-hidden="true">
        <img src={asset('demo-logo1.svg')} alt="" width="28" height="28" draggable={false} />
      </span>
    )
  }
  return (
    <span className="demo-choice__thumb demo-choice__thumb--billing" aria-hidden="true">
      <span className="demo-choice__mini">
        <span className="demo-choice__mini-kicker" />
        <span className="demo-choice__mini-price" />
        <span className="demo-choice__mini-track" />
      </span>
    </span>
  )
}

export function DemoPicker({
  selected,
  onSelect,
  variant,
  revealed = true,
}: {
  selected: DemoSample
  onSelect: (id: DemoSample) => void
  variant: 'menu' | 'dock'
  revealed?: boolean
}) {
  const menu = variant === 'menu'
  return (
    <div
      className={menu ? 'empty__demo-menu' : 'demo-dock'}
      data-revealed={revealed ? 'true' : 'false'}
      role={menu ? 'menu' : 'group'}
      aria-label="Demo samples"
      aria-hidden={menu && !revealed ? true : undefined}
    >
      {SAMPLES.map((sample, index) => {
        const on = sample.id === selected
        return (
          <button
            key={sample.id}
            type="button"
            role={menu ? 'menuitem' : undefined}
            className={menu ? 'empty__demo-choice' : 'demo-dock__item'}
            style={{ '--stagger': `${index * 50}ms` } as CSSProperties}
            data-demo={sample.id}
            aria-pressed={on}
            aria-label={`Watch the ${sample.label.toLowerCase()} sample`}
            tabIndex={menu && !revealed ? -1 : 0}
            onClick={() => onSelect(sample.id)}
          >
            <SampleThumb id={sample.id} />
            <span className="demo-choice__copy">
              <span className="demo-choice__label">{sample.label}</span>
              {menu ? <span className="demo-choice__hint">{sample.hint}</span> : null}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** Watch the demo, with the two samples revealed on hover or focus. */
export function WatchDemo({
  selected,
  onWatch,
  onPick,
}: {
  selected: DemoSample
  onWatch: () => void
  onPick: (id: DemoSample) => void
}) {
  const [open, setOpen] = useState(false)

  return (
    <div
      className="empty__demo"
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => setOpen(false)}
      onFocusCapture={() => setOpen(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false)
      }}
    >
      <button
        type="button"
        className="btn"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onWatch}
      >
        Watch the demo
      </button>
      <DemoPicker variant="menu" revealed={open} selected={selected} onSelect={onPick} />
    </div>
  )
}
