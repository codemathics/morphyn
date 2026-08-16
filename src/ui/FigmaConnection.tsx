/**
 * Whether the studio can read your Figma files, and what to do if it cannot.
 *
 * This replaces a pill in the title row that only ever rendered under OAuth and
 * referenced five tokens that do not exist in the stylesheet, so even where it
 * did render it was drawing an unstyled border and an untransitioned hover.
 * Locally, with no token on disk, the studio said nothing at all: the fields and
 * the primary action were fully live and the first sign of trouble was a failed
 * request.
 *
 * It sits on the panel floor rather than above the fields, pinned the same way
 * the export action is pinned to the floor of the right panel. Both are the one
 * thing in their column that should not depend on how far you have scrolled, and
 * putting them at the same height makes the two panels read as a pair.
 *
 * Being at the foot does not make it the place a failure is announced. A 401 is
 * reported by the notice directly under the frame fields, where the user is
 * already looking, and that notice carries its own sign-in action. This block
 * answers "am I connected" at rest; the notice answers "why did that not work"
 * at the moment it does not work.
 *
 * The rule the whole component follows: never offer a control that cannot fix
 * the problem. Hosted mode is fixed by signing in, so it gets a button. Local
 * mode needs a file on the server's disk, so it gets a sentence.
 */

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { FigmaAuth } from '../useFigmaAuth'
import { asset } from '../base'

/**
 * Figma's own five brand colours.
 *
 * The one place in this app where a literal colour is correct. Everything else
 * resolves to a theme token, but a brand mark has exactly one right set of
 * values: theming these, or deriving them from --accent, would render a logo
 * that is not Figma's. Deliberately outside the token system, named so it is
 * obvious they are a brand asset, and not a precedent for literals anywhere
 * else.
 */
const FIGMA_BRAND = {
  orange: '#F24E1E',
  salmon: '#FF7262',
  purple: '#A259FF',
  blue: '#1ABCFE',
  green: '#0ACF83',
} as const

/**
 * The Figma mark, at its real proportions.
 *
 * Official geometry on a 38 by 57 viewBox: a two wide by three tall grid of
 * 19px cells, three left-facing D shapes down the left column, a right-facing
 * half circle at the top right, and a true circle in the middle right. Width is
 * computed from height rather than set, because the mark is 2:3 and any pair of
 * hand-picked numbers eventually drifts off it.
 */
function FigmaMark({ height }: { height: number }) {
  return (
    <svg
      className="figmamark"
      width={(height * 38) / 57}
      height={height}
      viewBox="0 0 38 57"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M0 9.5C0 14.7467 4.25329 19 9.5 19H19V0H9.5C4.25329 0 0 4.25329 0 9.5Z"
        fill={FIGMA_BRAND.orange}
      />
      <path
        d="M19 0V19H28.5C33.7467 19 38 14.7467 38 9.5C38 4.25329 33.7467 0 28.5 0H19Z"
        fill={FIGMA_BRAND.salmon}
      />
      <path
        d="M0 28.5C0 33.7467 4.25329 38 9.5 38H19V19H9.5C4.25329 19 0 23.2533 0 28.5Z"
        fill={FIGMA_BRAND.purple}
      />
      <path
        d="M19 28.5C19 23.2533 23.2533 19 28.5 19C33.7467 19 38 23.2533 38 28.5C38 33.7467 33.7467 38 28.5 38C23.2533 38 19 33.7467 19 28.5Z"
        fill={FIGMA_BRAND.blue}
      />
      <path
        d="M0 47.5C0 42.2533 4.25329 38 9.5 38H19V47.5C19 52.7467 14.7467 57 9.5 57C4.25329 57 0 52.7467 0 47.5Z"
        fill={FIGMA_BRAND.green}
      />
    </svg>
  )
}

const SPINNER = (
  <svg
    className="spinner"
    width="12"
    height="12"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <circle cx="8" cy="8" r="6" opacity="0.28" />
    <path d="M8 2a6 6 0 0 1 6 6" />
  </svg>
)

function Shell({ children }: { children: ReactNode }) {
  return <section className="section section--static conn">{children}</section>
}

function WordmarkPair() {
  return (
    <>
      <img
        className="brand__wordmark brand__wordmark--dark"
        src={asset('morphyn-wordmark-dark.png')}
        alt=""
        width={1024}
        height={201}
        draggable={false}
      />
      <img
        className="brand__wordmark brand__wordmark--light"
        src={asset('morphyn-wordmark-light.png')}
        alt=""
        width={1024}
        height={201}
        draggable={false}
      />
    </>
  )
}

/**
 * Confirm before the session actually ends.
 *
 * Sign out used to fire on the first click. The product is about choosing
 * whether two frames should stay a pair, so leaving Figma gets the same beat:
 * a morph in, a chance to keep going, and logout only after the danger action.
 */
function UnhookAsk({
  open,
  onStay,
  onLeave,
  triggerRef,
}: {
  open: boolean
  onStay: () => void
  onLeave: () => void
  triggerRef: RefObject<HTMLButtonElement | null>
}) {
  const [mounted, setMounted] = useState(open)
  const [state, setState] = useState<'open' | 'closing'>(open ? 'open' : 'closing')
  const cardRef = useRef<HTMLDivElement>(null)
  const stayRef = useRef<HTMLButtonElement>(null)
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
    stayRef.current?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onStay()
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
      triggerRef.current?.focus()
    }
  }, [open, mounted, onStay, triggerRef])

  if (!mounted) return null

  return createPortal(
    <div className="unhook" data-state={state}>
      <div className="unhook__scrim" onPointerDown={onStay} />
      <div
        ref={cardRef}
        className="unhook__card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={leadId}
        onTransitionEnd={(e) => {
          if (e.target !== e.currentTarget) return
          if (state === 'closing') setMounted(false)
        }}
      >
        <span className="unhook__kicker" aria-hidden="true">
          <WordmarkPair />
        </span>
        <p className="unhook__title" id={titleId}>
          Let go of Figma?
        </p>
        <p className="unhook__lead" id={leadId}>
          The frames you already have stay as they are. This only ends the live link.
        </p>
        <div className="unhook__actions">
          <button ref={stayRef} type="button" className="btn btn--lead" onClick={onStay}>
            Keep going
          </button>
          <button type="button" className="btn unhook__leave" onClick={onLeave}>
            Sign out
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function FigmaConnection({
  figma,
  onConnect,
}: {
  figma: FigmaAuth
  /** Wraps figma.connect so anything already typed survives the navigation. */
  onConnect: () => void
}) {
  const { mode, connected, checked, user, redirecting, signInError, expired } = figma
  const [asking, setAsking] = useState(false)
  const signOutRef = useRef<HTMLButtonElement>(null)

  const ask = (
    <UnhookAsk
      open={asking}
      triggerRef={signOutRef}
      onStay={() => setAsking(false)}
      onLeave={() => {
        setAsking(false)
        void figma.disconnect()
      }}
    />
  )

  // Before the first answer the only truthful summary is that we are asking.
  // Rendering the disconnected block here would flash a state that may turn out
  // to be false a few milliseconds later.
  if (!checked) {
    return (
      <>
        <Shell>
          <div className="section__head">
            <span className="section__title">Figma</span>
            <span className="section__summary">Checking</span>
          </div>
        </Shell>
        {ask}
      </>
    )
  }

  if (connected) {
    return (
      <>
        <Shell>
          <div className="section__head">
            <span className="section__title conn__id">
              {/*
                The mark appears in full colour exactly where a live Figma
                relationship exists, so its presence is itself the connected
                signal. Connected and disconnected are never told apart by colour
                alone: the summary beside it reads either a handle or the words
                "Not connected", and only the connected row carries Sign out.
              */}
              <FigmaMark height={12} />
              Figma
            </span>
            <span className="section__summary conn__who" title={user?.email ?? undefined}>
              {mode === 'oauth' ? user?.handle || 'Signed in' : 'Local token'}
            </span>
            {mode === 'oauth' ? (
              <button
                ref={signOutRef}
                type="button"
                className="conn__signout"
                aria-haspopup="dialog"
                aria-expanded={asking}
                onClick={() => setAsking(true)}
              >
                Sign out
              </button>
            ) : null}
          </div>
        </Shell>
        {ask}
      </>
    )
  }

  if (mode === 'oauth') {
    return (
      <>
      <Shell>
        <div className="section__head">
          <span className="section__title">Figma</span>
          <span className="section__summary">{expired ? 'Handshake went cold' : 'Not connected'}</span>
        </div>
        <div className="section__body conn__body">
          {signInError ? (
            signInError.tone === 'error' ? (
              <div className="notice notice--error" role="alert">
                <p className="notice__title">The handshake did not land</p>
                <p className="notice__detail">{signInError.message}</p>
              </div>
            ) : (
              // Cancelling is a decision, not a fault. Reporting it in red
              // would tell the user they broke something by changing their mind.
              <div className="notice">{signInError.message}</div>
            )
          ) : expired ? (
            <div className="notice notice--warn">
              The Figma handshake went cold. Signing in again picks up where you left off.
            </div>
          ) : (
            <p className="conn__lede">
              Sign in with Figma so the studio can read the frames you link. It only reads, and
              never writes to your files.
            </p>
          )}
          <button
            type="button"
            className="btn btn--primary btn--block conn__cta"
            onClick={onConnect}
            disabled={redirecting}
          >
            {redirecting ? (
              SPINNER
            ) : (
              /*
               * The mark sits on the accent, not on a plate. A 20px white
               * chip used to stand in for the field this logo is drawn for,
               * because the blue cell measured 1.00:1 on the fill and the
               * green 1.06:1. That chip is gone on purpose: this is a
               * coloured button with a brand mark, not a logo badge. Height
               * is 15 so each of the five cells lands on a 5px step of the
               * 2:3 construction (10 by 15), one step up from the 12px
               * status-row mark now that the chip is not there to give it
               * a field.
               */
              <span className="conn__brand">
                <FigmaMark height={15} />
              </span>
            )}
            {redirecting ? 'Opening Figma' : signInError || expired ? 'Try again' : 'Connect Figma'}
          </button>
        </div>
      </Shell>
      {ask}
      </>
    )
  }

  return (
    <>
    <Shell>
      <div className="section__head">
        <span className="section__title">Figma</span>
        <span className="section__summary conn__summary--needed">No token</span>
      </div>
      <div className="section__body conn__body">
        <p className="conn__lede">
          This studio is running locally, so it reads one Figma personal access token from the
          machine it runs on. Create a token in your Figma account settings, save it to{' '}
          <span className="conn__path">~/.figma-token</span>, then restart the server.
        </p>
        <button type="button" className="btn conn__recheck" onClick={() => void figma.refresh()}>
          Check again
        </button>
      </div>
    </Shell>
    {ask}
    </>
  )
}
