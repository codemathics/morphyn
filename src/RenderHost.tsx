/**
 * The headless render target.
 *
 * The exporter loads this route and drives it through three globals. Rendering
 * is committed synchronously on seek so that when the exporter's double-rAF
 * resolves, the pixels on screen are genuinely the frame it asked for — an
 * async render would let it capture the previous frame at speed.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { buildTimeline, type MotionConfig } from './engine/choreograph'
import { Film, type FilmConfig } from './render/Film'
import { makeLoop } from './engine/timeline'
import { loadFonts } from './render/fonts'
import type { Scene } from './engine/types'

export interface RenderPayload {
  before: Scene
  after: Scene
  motion: MotionConfig
  film: FilmConfig
  /** When true the film returns to the before state instead of cutting back. */
  loop?: boolean
}

declare global {
  interface Window {
    __morphInit?: (payload: RenderPayload) => Promise<{ ok: true } | { error: string }>
    __morphSeek?: (timeMs: number) => void
    __morphReady?: boolean
  }
}

/**
 * Decode every Figma-rendered stand-in before the first capture.
 *
 * Individually tolerant: one expired URL should degrade a single icon, not
 * stall the render behind a promise that never settles.
 */
async function preloadImages(elements: { imageFallback?: string }[]): Promise<void> {
  const urls = [...new Set(elements.map((el) => el.imageFallback).filter(Boolean) as string[])]
  if (!urls.length) return

  await Promise.all(
    urls.map(
      (src) =>
        new Promise<void>((resolve) => {
          const img = new Image()
          img.onload = () => resolve()
          img.onerror = () => resolve()
          img.src = src
          // Already cached images may never fire onload.
          if (img.complete) resolve()
        }),
    ),
  )
}

export function RenderHost() {
  const [payload, setPayload] = useState<RenderPayload | null>(null)
  const [time, setTime] = useState(0)
  const timeRef = useRef(0)

  const loop = useMemo(() => {
    if (!payload) return null
    const forward = buildTimeline(payload.before, payload.after, payload.motion)
    const back = payload.loop
      ? buildTimeline(payload.after, payload.before, payload.motion)
      : null
    return makeLoop(forward, back)
  }, [payload])

  const seek = useCallback((timeMs: number) => {
    timeRef.current = timeMs
    // Synchronous commit: the exporter captures immediately after this returns.
    flushSync(() => setTime(timeMs))
  }, [])

  useEffect(() => {
    window.__morphSeek = seek
    window.__morphInit = async (next: RenderPayload) => {
      try {
        if (!next?.before || !next?.after) return { error: 'Payload missing a scene' }
        window.__morphReady = false
        flushSync(() => setPayload(next))
        await loadFonts([...next.before.fonts, ...next.after.fonts])
        // Figma-rendered stand-ins are fetched over the network. Without this
        // the first frames would capture before they decoded and ship a video
        // whose icons pop in a second late.
        await preloadImages([...next.before.elements, ...next.after.elements])
        // One more frame so the first layout after font swap is settled.
        await new Promise<void>((r) => requestAnimationFrame(() => r()))
        window.__morphReady = true
        return { ok: true as const }
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) }
      }
    }

    return () => {
      delete window.__morphInit
      delete window.__morphSeek
      delete window.__morphReady
    }
  }, [seek])

  if (!loop || !payload) {
    return <div style={{ width: '100vw', height: '100vh', background: '#000' }} />
  }

  return (
    <div style={{ margin: 0, padding: 0, lineHeight: 0 }}>
      <Film loop={loop} time={time} config={payload.film} />
    </div>
  )
}
