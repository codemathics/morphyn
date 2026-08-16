import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * After a reload, ask whether to keep the pair that was in progress.
 *
 * A refresh cannot be intercepted with a styled dialog. This is the half that
 * can be: the session is already back, and the choice is keep going or start
 * a fresh studio. Escape keeps the work. window.confirm is not used here.
 */
export function ResumeAsk({
  open,
  onKeep,
  onClose,
}: {
  open: boolean
  onKeep: () => void
  onClose: () => void
}) {
  const [mounted, setMounted] = useState(open)
  const [state, setState] = useState<'open' | 'closing'>(open ? 'open' : 'closing')
  const cardRef = useRef<HTMLDivElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const leadId = useId()

  useEffect(() => {
    if (open) {
      setMounted(true)
      const id = requestAnimationFrame(() => {
        requestAnimationFrame(() => setState('open'))
      })
      return () => cancelAnimationFrame(id)
    }
    setState('closing')
  }, [open])

  useEffect(() => {
    if (!open || !mounted) return
    const card = cardRef.current
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    keepRef.current?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onKeep()
        return
      }
      if (e.key !== 'Tab' || !card) return
      const list = [...card.querySelectorAll<HTMLButtonElement>('button')].filter((el) => !el.disabled)
      if (list.length === 0) return
      const first = list[0]
      const last = list[list.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [open, mounted, onKeep])

  if (!mounted) return null

  return createPortal(
    <div className="resume" data-state={state}>
      <div className="resume__scrim" onPointerDown={onKeep} />
      <div
        ref={cardRef}
        className="resume__card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={leadId}
        onTransitionEnd={(e) => {
          if (e.target !== e.currentTarget) return
          if (state === 'closing') setMounted(false)
        }}
      >
        <ClipOnTheTable />
        <p className="resume__title" id={titleId}>
          Leave this clip on the table?
        </p>
        <p className="resume__lead" id={leadId}>
          A refresh does not have to throw the pair away. Keep going, or close it and start a
          fresh studio.
        </p>
        <div className="resume__actions">
          <button ref={keepRef} type="button" className="btn btn--lead" onClick={onKeep}>
            Keep going
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close it
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/**
 * Two frames and the morph caught between them, sitting on a table.
 *
 * The product is a pair becoming one clip. This is that beat, paused mid-way,
 * so the question is about a thing you can see rather than a generic confirm.
 */
function ClipOnTheTable() {
  return (
    <div className="resume__table" aria-hidden="true">
      <div className="resume__frame resume__frame--before">
        <span className="resume__chrome" />
        <span className="resume__bar" />
        <span className="resume__bar resume__bar--short" />
      </div>
      <div className="resume__mid">
        <span className="resume__ghost resume__ghost--a" />
        <span className="resume__ghost resume__ghost--b" />
      </div>
      <div className="resume__frame resume__frame--after">
        <span className="resume__chrome" />
        <span className="resume__block" />
      </div>
    </div>
  )
}
