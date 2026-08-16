/**
 * The single door to the studio server.
 *
 * Browsers collapse every network-level failure into one opaque
 * `TypeError: Failed to fetch` — server down, socket dropped, DNS gone, request
 * aborted. Showing that string to a user tells them nothing and, worse, looks
 * like the app is broken when the actual fix is "start the server". Everything
 * here exists to turn that one useless message back into a specific, actionable
 * one.
 */

export interface ApiFailure {
  /** Short headline for the notice. */
  title: string
  /** What actually went wrong, in a sentence. */
  detail: string
  /** What to do about it, when there is something to do. */
  hint?: string
  /** Whether retrying the identical request could plausibly work. */
  retryable: boolean
  /** HTTP status, when the failure got as far as a reply. Lets a caller tell a
   *  401 from everything else without matching on the message text. */
  status?: number
  /**
   * A path the user can be sent to in order to fix this, supplied by the
   * server. Today that is only the OAuth start route on a 401, and it is null
   * in local mode by design: no button can put a token on someone's disk, so
   * that case has to be words rather than a control.
   */
  connect?: string | null
}

export class ApiError extends Error implements ApiFailure {
  title: string
  detail: string
  hint?: string
  retryable: boolean
  status?: number
  connect?: string | null

  constructor(failure: ApiFailure) {
    super(failure.detail)
    this.name = 'ApiError'
    this.title = failure.title
    this.detail = failure.detail
    this.hint = failure.hint
    this.retryable = failure.retryable
    this.status = failure.status
    this.connect = failure.connect
  }
}

/** Long enough for a heavy frame, short enough that a hang still ends. */
const DEFAULT_TIMEOUT_MS = 120_000

export interface PostOptions {
  timeoutMs?: number
  /** Lets a caller cancel, e.g. when the user edits the inputs mid-request. */
  signal?: AbortSignal
  /** Used in messages: "The {label} did not land". */
  label?: string
}

export async function postJson<T>(
  path: string,
  body: unknown,
  { timeoutMs = DEFAULT_TIMEOUT_MS, signal, label = 'request' }: PostOptions = {},
): Promise<T> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), timeoutMs)

  const onOuterAbort = () => controller.abort()
  signal?.addEventListener('abort', onOuterAbort)

  let res: Response
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (err) {
    if (signal?.aborted) {
      throw new ApiError({
        title: 'Pulled back',
        detail: 'The request was cancelled.',
        retryable: true,
      })
    }

    if (controller.signal.aborted) {
      throw new ApiError({
        title: 'That frame took too long',
        detail: `The server did not answer within ${Math.round(timeoutMs / 1000)}s.`,
        hint: 'Very large frames can exceed this. Try linking a single frame rather than a page.',
        retryable: true,
      })
    }

    // The only remaining cause is that the connection never got anywhere.
    throw new ApiError({
      title: 'The studio is not answering',
      detail: 'The request never left the browser, so the local server is probably not running.',
      hint: 'Start it with pnpm dev, then try again.',
      retryable: true,
    })
  } finally {
    window.clearTimeout(timer)
    signal?.removeEventListener('abort', onOuterAbort)
  }

  // Read as text first. Parsing straight to JSON loses the real error whenever
  // the server replies with a proxy error page or an empty body.
  const raw = await res.text().catch(() => '')
  let parsed: any = null
  if (raw) {
    try {
      parsed = JSON.parse(raw)
    } catch {
      /* handled below */
    }
  }

  if (!res.ok) {
    if (parsed?.error) {
      throw new ApiError({
        title: `The ${label} did not land`,
        detail: String(parsed.error),
        retryable: res.status >= 500 || res.status === 429,
        status: res.status,
        connect: typeof parsed.connect === 'string' ? parsed.connect : null,
      })
    }
    throw new ApiError({
        title: `The ${label} did not land`,
        detail: `The server replied ${res.status}${res.statusText ? ` ${res.statusText}` : ''}.`,
      hint: raw ? raw.slice(0, 160) : undefined,
      retryable: res.status >= 500,
      status: res.status,
    })
  }

  if (parsed === null) {
    throw new ApiError({
        title: `The ${label} did not land`,
        detail: 'The server returned a response that was not valid JSON.',
      hint: raw ? raw.slice(0, 160) : 'The response was empty.',
      retryable: true,
    })
  }

  return parsed as T
}

/** Normalize anything thrown into something the notice can render. */
export function toFailure(err: unknown): ApiFailure {
  if (err instanceof ApiError) return err
  if (err instanceof Error) {
    return { title: 'That morph did not finish', detail: err.message, retryable: true }
  }
  return { title: 'That morph did not finish', detail: String(err), retryable: true }
}
