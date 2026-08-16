/**
 * A tip-jar that belongs to this studio, not a pasted badge.
 *
 * credit  - quiet line in the studio panel
 * button  - filled pill in the landing footer
 * corner  - two frames float top-left; they meet, spray, then the ask
 *           arrives on hover
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { useReducedMotion } from '../theme'

const BMC_HREF = 'https://buymeacoffee.com/codemathics'

const EMOJI = ['✨', '🎉', '☕', '🎬', '💜']
const COLORS = [
  'var(--accent)',
  'var(--accent-line)',
  'var(--good)',
  'var(--warn)',
  'var(--danger)',
  'var(--text)',
]

interface Bit {
  id: number
  tx: number
  ty: number
  spin: number
  delay: number
  duration: number
  size: number
  color: string
  emoji?: string
}

function sprayBits(seed: number): Bit[] {
  const bits: Bit[] = []
  for (let i = 0; i < 12; i++) {
    const angle = (Math.random() - 0.5) * Math.PI * 1.35
    const dist = 28 + Math.random() * 42
    bits.push({
      id: seed * 100 + i,
      tx: Math.cos(angle) * dist,
      ty: Math.sin(angle) * dist - 8,
      spin: (Math.random() - 0.5) * 420,
      delay: Math.random() * 0.06,
      duration: 0.55 + Math.random() * 0.28,
      size: 4 + Math.random() * 3,
      color: COLORS[i % COLORS.length],
    })
  }
  for (let i = 0; i < 5; i++) {
    const angle = (Math.random() - 0.5) * Math.PI * 1.1
    const dist = 36 + Math.random() * 36
    bits.push({
      id: seed * 100 + 50 + i,
      tx: Math.cos(angle) * dist,
      ty: Math.sin(angle) * dist - 12,
      spin: (Math.random() - 0.5) * 80,
      delay: 0.02 + Math.random() * 0.08,
      duration: 0.7 + Math.random() * 0.25,
      size: 12 + Math.random() * 4,
      color: 'transparent',
      emoji: EMOJI[i % EMOJI.length],
    })
  }
  return bits
}

function CoffeeCorner() {
  const reduced = useReducedMotion()
  const [open, setOpen] = useState(false)
  const [meeting, setMeeting] = useState(false)
  const [bits, setBits] = useState<Bit[]>([])
  const seed = useRef(0)
  const meetTimer = useRef(0)

  const collide = useCallback(() => {
    if (document.hidden) return
    seed.current += 1
    setMeeting(true)
    setBits(sprayBits(seed.current))
    window.clearTimeout(meetTimer.current)
    meetTimer.current = window.setTimeout(() => setMeeting(false), 220)
  }, [])

  useEffect(() => {
    if (open || reduced) {
      setMeeting(false)
      setBits([])
      return
    }
    const kick = window.setTimeout(collide, 900)
    const beat = window.setInterval(collide, 3000)
    return () => {
      window.clearTimeout(kick)
      window.clearInterval(beat)
      window.clearTimeout(meetTimer.current)
    }
  }, [open, reduced, collide])

  return (
    <a
      className="coffee coffee--corner"
      href={BMC_HREF}
      target="_blank"
      rel="noreferrer"
      aria-label="buy the next frame a coffee"
      data-open={open ? 'true' : undefined}
      data-meet={meeting ? 'true' : undefined}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <span className="coffee__spray" aria-hidden="true">
        {bits.map((bit) => (
          <i
            key={bit.id}
            className={bit.emoji ? 'coffee__bit coffee__bit--emoji' : 'coffee__bit'}
            style={
              {
                '--tx': `${bit.tx.toFixed(1)}px`,
                '--ty': `${bit.ty.toFixed(1)}px`,
                '--spin': `${bit.spin.toFixed(0)}deg`,
                '--bit-d': `${bit.duration.toFixed(2)}s`,
                '--bit-delay': `${bit.delay.toFixed(2)}s`,
                '--bit-s': `${bit.size.toFixed(1)}px`,
                '--bit-c': bit.color,
              } as CSSProperties
            }
          >
            {bit.emoji}
          </i>
        ))}
      </span>
      <span className="coffee__stack" aria-hidden="true">
        <i className="coffee__card coffee__card--before" />
        <i className="coffee__card coffee__card--after" />
      </span>
      <span className="coffee__line">buy the next frame a coffee</span>
    </a>
  )
}

export function BuyCoffee({
  variant = 'credit',
}: {
  variant?: 'credit' | 'button' | 'corner'
}) {
  if (variant === 'corner') return <CoffeeCorner />

  return (
    <a
      className={variant === 'button' ? 'coffee coffee--btn' : 'coffee'}
      href={BMC_HREF}
      target="_blank"
      rel="noreferrer"
    >
      buy the next frame a coffee
    </a>
  )
}
