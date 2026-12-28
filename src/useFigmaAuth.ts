/**
 * Figma connection state.
 *
 * Two modes, and the UI has to tell them apart. Run locally the server holds a
 * personal access token and there is nothing a button can connect, so the only
 * honest thing to show is what is missing. Deployed, the token belongs to
 * whoever is looking at the screen and signing in is the first thing they need.
 *
 * The third state is "we do not know yet", and it used to be missing: the
 * initial value claimed `connected: true`, so the studio asserted a working
 * connection before it had asked. Everything downstream of that was a guess
 * presented as a fact.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { appPath } from './base'

export interface FigmaAuthState {
  /** 'local' = server-held personal access token. 'oauth' = per-user sign-in. */
  mode: 'local' | 'oauth'
  connected: boolean
  user: { handle: string; email?: string } | null
}

/**
 * What is true before /api/auth/me answers. Not connected, so nothing offers a
 * capability it may not have; `checked` is what separates this from a real
 * disconnection, and the UI must consult it rather than treating this as news.
 */
const UNKNOWN: FigmaAuthState = { mode: 'local', connected: false, user: null }

export interface SignInOutcome {
  /** 'info' is a choice the user made; 'error' is something that went wrong. */
  tone: 'info' | 'error'
  message: string
}

/**
 * Figma's consent screen sends a cancelled or refused sign-in back through the
 * server as `/?figma=<code>`. Plain English for the codes it actually uses, and
 * the code itself for anything else, which is still better than silence.
 *
 * Pressing Cancel is not a failure and is not painted as one. The server takes
 * the same view, which is why it routes a denial back into the studio instead
 * of onto an error page.
 */
function describeSignInError(code: string): SignInOutcome {
  if (code === 'access_denied') {
    return { tone: 'info', message: 'You cancelled the Figma sign-in, so nothing was connected.' }
  }
  if (code === 'invalid_scope') {
    return { tone: 'error', message: 'Figma refused the permissions this studio asked for.' }
  }
  return { tone: 'error', message: `Figma refused the sign-in and gave the reason "${code}".` }
}

/**
 * Reads and clears the sign-in outcome the callback left in the URL.
 *
 * Two params, because there are two ways to come back unhappy. `figma` is the
 * consent screen refusing, which is a code. `figma_error` is the code exchange
 * failing afterwards, which the server has already written as a sentence for a
 * human, so it is passed through untouched rather than re-described here.
 */
function takeSignInError(): SignInOutcome | null {
  const params = new URLSearchParams(window.location.search)
  const code = params.get('figma')
  const failed = params.get('figma_error')
  const outcome: SignInOutcome | null = failed
    ? { tone: 'error', message: failed }
    : code
      ? describeSignInError(code)
      : null
  if (!outcome) return null

  // Stripped from the address bar immediately. Left in place, a reload would
  // resurrect an error the user has already dealt with.
  params.delete('figma')
  params.delete('figma_error')
  const query = params.toString()
  window.history.replaceState(
    null,
    '',
    window.location.pathname + (query ? `?${query}` : '') + window.location.hash,
  )
  return outcome
}

/*
 * Read at module load rather than inside the state initializer below.
 *
 * StrictMode invokes initializers twice in development, and reading this also
 * strips it from the URL: the first call took the message and cleared the
 * param, the second found nothing, and React kept the second answer. The
 * notice therefore never appeared in dev while working in a production build,
 * which is the worst possible arrangement. It is a fact about this page load,
 * not about any component, so it is read once, here.
 */
const INITIAL_SIGN_IN_ERROR = takeSignInError()

export function useFigmaAuth() {
  const [state, setState] = useState<FigmaAuthState>(UNKNOWN)
  const [checked, setChecked] = useState(false)
  const [redirecting, setRedirecting] = useState(false)
  const [signInError, setSignInError] = useState<SignInOutcome | null>(INITIAL_SIGN_IN_ERROR)
  const [expired, setExpired] = useState(false)

  // Read by reportUnauthorized, which fires from a request callback and would
  // otherwise close over whatever `connected` was when that request started.
  const connectedRef = useRef(false)
  connectedRef.current = state.connected

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(appPath('/api/auth/me'))
      if (res.ok) setState((await res.json()) as FigmaAuthState)
    } catch {
      // An unreachable server is already reported by whatever the user does
      // next; it should not also paint a spurious "disconnected" state here.
    } finally {
      setChecked(true)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Signing in is what resolves both of these, so neither should outlive it.
  useEffect(() => {
    if (!state.connected) return
    setExpired(false)
    setSignInError(null)
  }, [state.connected])

  const connect = useCallback(() => {
    setRedirecting(true)
    // Full navigation, not fetch: this leaves the app for Figma's consent
    // screen and comes back to the same path.
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search)
    window.location.href = `${appPath('/api/auth/figma/start')}?returnTo=${returnTo}`
  }, [])

  const disconnect = useCallback(async () => {
    await fetch(appPath('/api/auth/logout'), { method: 'POST' }).catch(() => {})
    await refresh()
  }, [refresh])

  /**
   * A request came back 401. If the studio believed it was connected, the
   * session ended underneath it (a refresh that failed clears the cookie
   * server-side), and "your session expired" is a different sentence from
   * "you never signed in". Only the client knows which of the two it is.
   */
  const reportUnauthorized = useCallback(() => {
    if (connectedRef.current) setExpired(true)
    void refresh()
  }, [refresh])

  const dismissSignInError = useCallback(() => setSignInError(null), [])

  return {
    ...state,
    checked,
    redirecting,
    signInError,
    expired,
    connect,
    disconnect,
    refresh,
    reportUnauthorized,
    dismissSignInError,
  }
}

export type FigmaAuth = ReturnType<typeof useFigmaAuth>
