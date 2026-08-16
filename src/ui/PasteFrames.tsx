import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ApiFailure } from '../api'
import { FrameField } from './FrameField'

/**
 * The empty-state paste path.
 *
 * Jumping focus into the left panel hid the fields behind a dock animation and
 * made the stage CTA feel like it had done nothing. This is the same pair of
 * links and the same generate, in a dialog, sharing the panel's state so a
 * value typed here is already in the sidebar when the card closes.
 */
export function PasteFrames({
  open,
  onClose,
  triggerRef,
  beforeUrl,
  afterUrl,
  onBeforeUrl,
  onAfterUrl,
  onGenerate,
  canGenerate,
  loading,
  guidance,
  error,
  generateLabel,
  settledBefore,
  settledAfter,
  onConnect,
  onRetry,
}: {
  open: boolean
  onClose: () => void
  triggerRef: RefObject<HTMLButtonElement>
  beforeUrl: string
  afterUrl: string
  onBeforeUrl: (value: string) => void
  onAfterUrl: (value: string) => void
  onGenerate: () => Promise<boolean>
  canGenerate: boolean
  loading: boolean
  guidance: string
  error: ApiFailure | null
  generateLabel: ReactNode
  settledBefore: boolean
  settledAfter: boolean
  onConnect: () => void
  onRetry: () => void
}) {
  const [mounted, setMounted] = useState(open)
  const [state, setState] = useState<'open' | 'closing'>(open ? 'open' : 'closing')
  const cardRef = useRef<HTMLDivElement>(null)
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
    // The card, not the before input. Autofocusing the field would kill the
    // start-here rim the moment the dialog opened, which is the one moment
    // the hint is supposed to be visible.
    cardRef.current?.focus()

    const focusables = () => {
      if (!card) return []
      return [...card.querySelectorAll<HTMLElement>('button, input')].filter(
        (el) => !el.hasAttribute('disabled'),
      )
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
        return
      }
      if (e.key !== 'Tab') return
      const list = focusables()
      if (list.length === 0) return
      const head = list[0]
      const tail = list[list.length - 1]
      if (e.shiftKey && document.activeElement === head) {
        e.preventDefault()
        tail.focus()
      } else if (!e.shiftKey && document.activeElement === tail) {
        e.preventDefault()
        head.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
      triggerRef.current?.focus()
    }
  }, [open, mounted, onClose, triggerRef])

  if (!mounted) return null

  return createPortal(
    <div className="paste" data-state={state}>
      <div className="paste__scrim" onPointerDown={onClose} />
      <div
        ref={cardRef}
        className="paste__card"
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={leadId}
        onTransitionEnd={(e) => {
          if (e.target !== e.currentTarget) return
          if (state === 'closing') setMounted(false)
        }}
      >
        <p className="paste__title" id={titleId}>
          Paste your frames
        </p>
        <p className="paste__lead" id={leadId}>
          Link the same screen twice: before your change, and after it.
        </p>
        <form
          className="paste__form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void onGenerate().then((ok) => {
              if (ok) onClose()
            })
          }}
        >
          <FrameField
            id="paste-before-url"
            label="Before"
            placeholder="figma.com/design/…?node-id=1-234"
            value={beforeUrl}
            settled={settledBefore}
            invite
            onChange={onBeforeUrl}
          />
          <FrameField
            id="paste-after-url"
            label="After"
            placeholder="figma.com/design/…?node-id=5-678"
            value={afterUrl}
            settled={settledAfter}
            onChange={onAfterUrl}
          />
          <button
            type="submit"
            className={`btn btn--primary btn--block${loading ? ' btn--busy' : ''}`}
            disabled={!canGenerate}
            aria-busy={loading || undefined}
            aria-describedby="paste-generate-guidance"
          >
            {generateLabel}
          </button>
        </form>
        <p className="hint" id="paste-generate-guidance">
          {guidance}
        </p>
        {error ? (
          <div className="notice notice--error" role="alert">
            <p className="notice__title">{error.title}</p>
            <p className="notice__detail">{error.detail}</p>
            {error.hint ? <p className="notice__hint">{error.hint}</p> : null}
            {error.connect ? (
              <button type="button" className="notice__action" onClick={onConnect}>
                Connect Figma
              </button>
            ) : error.retryable ? (
              <button
                type="button"
                className="notice__action"
                onClick={onRetry}
                disabled={!canGenerate}
              >
                Try again
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}
