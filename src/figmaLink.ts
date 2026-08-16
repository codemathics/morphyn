/**
 * Reading a Figma frame link in the browser.
 *
 * The authoritative parser is server-side, in `parseFigmaUrl`, and it is
 * unreachable until a credential exists: POST /api/scene answers 401 before it
 * ever looks at the URL. So a wrong link and a missing token produced the same
 * message, and there was no way for the studio to say which one it was. This
 * exists to name a bad link before any request is made.
 *
 * Deliberately in step with `parseFigmaUrl`: it accepts what that accepts and
 * refuses for the same reasons, so a field marked good is never a link the
 * server then rejects.
 */

export interface FrameTarget {
  fileKey: string
  /** Colon form, e.g. "1:234", which is what the Figma API wants. */
  nodeId: string
}

export type FrameLink =
  | { state: 'empty' }
  | ({ state: 'ok'; href: string } & FrameTarget)
  /** 'warn' is a Figma link one step from correct; 'error' is not one at all. */
  | { state: 'problem'; tone: 'warn' | 'error'; message: string }

/** The "<fileKey>:<nodeId>" shorthand the server accepts for scripted use. */
const BARE = /^([A-Za-z0-9]{10,})[:/]([0-9]+[:-][0-9]+)$/

/** Looks like a host and a path, so the only thing missing is the scheme. */
const SCHEMELESS = /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i

export function readFrameLink(input: string): FrameLink {
  const raw = input.trim()
  if (!raw) return { state: 'empty' }

  const bare = BARE.exec(raw)
  if (bare) {
    const nodeId = bare[2].replace('-', ':')
    return { state: 'ok', href: `${bare[1]}:${nodeId}`, fileKey: bare[1], nodeId }
  }

  let url: URL
  try {
    // Supplying a missing scheme rather than refusing the link. Pasting from
    // an address bar drops the https:// often enough that rejecting it is
    // pedantry, and the normalized href is what gets posted, so the server
    // still sees a URL it can parse.
    url = new URL(SCHEMELESS.test(raw) ? `https://${raw}` : raw)
  } catch {
    return {
      state: 'problem',
      tone: 'error',
      message: 'That is not a frame link yet. Paste the URL Figma copied.',
    }
  }

  if (!/(^|\.)figma\.com$/.test(url.hostname)) {
    return {
      state: 'problem',
      tone: 'error',
      message: `This morph starts on figma.com, and that link points at ${url.hostname}.`,
    }
  }

  const parts = url.pathname.split('/').filter(Boolean)
  const kindIndex = parts.findIndex((p) => p === 'design' || p === 'file' || p === 'board')
  if (kindIndex === -1 || !parts[kindIndex + 1]) {
    return {
      state: 'problem',
      tone: 'error',
      message: 'No file in that link. Open the frame and copy the link again.',
    }
  }

  const nodeParam = url.searchParams.get('node-id')
  if (!nodeParam) {
    return {
      state: 'problem',
      tone: 'warn',
      message:
        'That link opens the whole file. Right-click the frame and copy link to selection.',
    }
  }

  return {
    state: 'ok',
    href: url.toString(),
    fileKey: parts[kindIndex + 1],
    nodeId: decodeURIComponent(nodeParam).replace('-', ':'),
  }
}
