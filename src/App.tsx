import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  PRESETS,
  buildTimeline,
  reduceConfig,
  type MotionConfig,
  type PresetName,
} from './engine/choreograph'
import { summarizeMatch } from './engine/match'
import { makeLoop } from './engine/timeline'
import { framesScenes, sampleScenes, type DemoSample } from './engine/demo'
import { DEFAULT_FILM, FORMATS, Film, filmSize, type FilmConfig, type FilmFormat } from './render/Film'
import { describeFont, loadFonts } from './render/fonts'
import type { FontRef, Scene } from './engine/types'
import {
  Accordion,
  ColorField,
  Disclosure,
  Row,
  Rows,
  Section,
  Segmented,
  NumberField,
  Slider,
  Switch,
} from './ui/controls'
import { PanelRail, Resizer, usePanel, usePeekHandlers } from './ui/panels'
import { RenderOverlay } from './ui/RenderOverlay'
import { PresetPreview } from './ui/PresetPreview'
import { FigmaConnection } from './ui/FigmaConnection'
import { FrameField } from './ui/FrameField'
import { PasteFrames } from './ui/PasteFrames'
import { ResumeAsk } from './ui/ResumeAsk'
import { DemoPicker, WatchDemo } from './ui/DemoPicker'
import { ThemeToggle, Wordmark } from './ui/Wordmark'
import { BuyCoffee } from './ui/BuyCoffee'
import { appPath } from './base'
import { postJson, toFailure, type ApiFailure } from './api'
import { useFigmaAuth } from './useFigmaAuth'
import { readFrameLink } from './figmaLink'
import { useTheme } from './theme'

type Container = 'mp4' | 'webm' | 'prores' | 'gif'

interface ExportJob {
  id: string
  status: 'pending' | 'rendering' | 'encoding' | 'done' | 'error' | 'cancelled'
  progress: number
  error?: string
  frames: number
  /** Present once the file exists, so the download can state its size. */
  bytes?: number
}


function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const PLAY_ICON = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M4.5 2.7c0-.6.65-.96 1.15-.64l7.2 4.6a.75.75 0 0 1 0 1.27l-7.2 4.6a.75.75 0 0 1-1.15-.63V2.7Z" />
  </svg>
)

const PAUSE_ICON = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <rect x="3.6" y="2.6" width="3.2" height="10.8" rx="1" />
    <rect x="9.2" y="2.6" width="3.2" height="10.8" rx="1" />
  </svg>
)

const RESTART_ICON = (
  <svg
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
  >
    <rect x="3" y="3" width="2" height="10" rx="1" />
    <path d="M13 3.9v8.2c0 .62-.7.98-1.2.62l-5.6-4.1a.77.77 0 0 1 0-1.24l5.6-4.1c.5-.36 1.2 0 1.2.62Z" />
  </svg>
)

const LOADING_BEATS = ['Reading the before', 'Finding the after', 'Pairing the layers'] as const

/**
 * The generate label while Figma is being read.
 *
 * A static "Reading layers" sat still on a button the disabled style had
 * already turned into an empty field, so the wait felt like a refusal. The
 * two frames ease toward each other and the line names the beat, then the
 * real label returns the moment the request ends. Nothing here delays it.
 */
function GenerateBusy({ loading }: { loading: boolean }) {
  const reduced = useReducedMotion()
  const [beat, setBeat] = useState(0)

  useEffect(() => {
    if (!loading || reduced) {
      setBeat(0)
      return
    }
    const id = window.setInterval(() => {
      setBeat((n) => (n + 1) % LOADING_BEATS.length)
    }, 820)
    return () => window.clearInterval(id)
  }, [loading, reduced])

  if (!loading) return <>Generate</>

  const phrase = reduced ? 'Pairing the layers' : LOADING_BEATS[beat]
  return (
    <span className="genload">
      <span className="genload__pair" aria-hidden="true">
        <i className="genload__frame genload__frame--before" />
        <i className="genload__frame genload__frame--after" />
      </span>
      <span className="genload__phrase" key={phrase}>
        {phrase}
      </span>
    </span>
  )
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setReduced(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return reduced
}

function formatTime(ms: number): string {
  const s = Math.floor(ms / 1000)
  const cs = Math.floor((ms % 1000) / 10)
  return `${s}.${String(cs).padStart(2, '0')}s`
}

/**
 * The pasted links, carried across the sign-in round trip.
 *
 * Connecting Figma is a full navigation to figma.com and back, which discards
 * component state. A visitor who pasted two links, hit a 401 and then signed in
 * came back to two empty fields and had to fetch both links again.
 *
 * sessionStorage rather than localStorage: these point into someone's private
 * files, so they should die with the tab rather than persist on a shared
 * machine. Not the returnTo query string either, which would write them into
 * the server's request log and into browser history.
 */
const FRAMES_KEY = 'morph.frames'
/** Cheap flags plus the two URLs. Never tokens. Dies with the tab. */
const SESSION_KEY = 'morph.session'
/** Set before the Figma round trip so a return is not treated as a refresh. */
const OAUTH_KEY = 'morph.oauth'
/** Last demo sample on this tab. Cheap, and it dies with the session. */
const DEMO_KEY = 'morph.demo-sample'

function readDemoSample(): DemoSample {
  try {
    const value = sessionStorage.getItem(DEMO_KEY)
    if (value === 'logos' || value === 'billing') return value
  } catch {
    /* private mode still gets the default */
  }
  return 'logos'
}

function writeDemoSample(id: DemoSample) {
  try {
    sessionStorage.setItem(DEMO_KEY, id)
  } catch {
    /* remembering the choice is optional */
  }
}

type StudioSession = {
  before: string
  after: string
  hasTimeline: boolean
  exportInFlight: boolean
}

function emptySession(): StudioSession {
  return { before: '', after: '', hasTimeline: false, exportInFlight: false }
}

function sessionHasWork(s: StudioSession | null): boolean {
  if (!s) return false
  return Boolean(s.before.trim() || s.after.trim() || s.hasTimeline || s.exportInFlight)
}

function readStashedFrames(): { before: string; after: string } {
  try {
    const raw = sessionStorage.getItem(FRAMES_KEY)
    if (!raw) return { before: '', after: '' }
    const parsed = JSON.parse(raw) as { before?: unknown; after?: unknown }
    return { before: String(parsed.before ?? ''), after: String(parsed.after ?? '') }
  } catch {
    // Private browsing modes throw on storage access. Losing the stash makes
    // for a worse round trip, not a broken one.
    return { before: '', after: '' }
  }
}

function readStudioSession(): StudioSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StudioSession>
    return {
      before: String(parsed.before ?? ''),
      after: String(parsed.after ?? ''),
      hasTimeline: parsed.hasTimeline === true,
      exportInFlight: parsed.exportInFlight === true,
    }
  } catch {
    return null
  }
}

function readOauthFlag(): boolean {
  try {
    return sessionStorage.getItem(OAUTH_KEY) === '1'
  } catch {
    return false
  }
}

function writeStudioSession(s: StudioSession) {
  try {
    if (!sessionHasWork(s)) {
      sessionStorage.removeItem(SESSION_KEY)
      return
    }
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(s))
  } catch {
    /* a missing stash is a worse refresh, not a broken studio */
  }
}

/**
 * The 401 body in local mode is written for whoever runs the server: "Set
 * FIGMA_CLIENT_ID/FIGMA_CLIENT_SECRET/PUBLIC_ORIGIN for OAuth, or put a
 * personal access token in ~/.figma-token." It leads with a mode the reader is
 * not in and names three variables they have no reason to have heard of. That
 * string belongs to the server and cannot be changed from here, so the one case
 * the studio can identify is restated in its own voice.
 */
function credentialFailure(mode: 'local' | 'oauth', failure: ApiFailure): ApiFailure {
  if (mode !== 'local') return failure
  return {
    title: 'No handshake on this machine',
    detail:
      'The studio is running locally, so it reads one personal access token from the machine it runs on.',
    hint: 'Create a token in your Figma account settings, save it to ~/.figma-token, then restart the server.',
    retryable: false,
  }
}

export function App() {
  // Read, not consumed, in the initializer: StrictMode invokes it twice in
  // development, and clearing here would make the second call return nothing.
  const [stashed] = useState(readStashedFrames)
  const [pendingSession] = useState(readStudioSession)
  const [oauthReturn] = useState(readOauthFlag)
  const [resume, setResume] = useState<StudioSession | null>(() =>
    !oauthReturn && sessionHasWork(pendingSession) ? pendingSession : null,
  )
  const [beforeUrl, setBeforeUrl] = useState(stashed.before)
  const [afterUrl, setAfterUrl] = useState(stashed.after)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [demoSample, setDemoSample] = useState<DemoSample>(readDemoSample)
  const pasteBtnRef = useRef<HTMLButtonElement>(null)
  const [before, setBefore] = useState<Scene | null>(null)
  const [after, setAfter] = useState<Scene | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<ApiFailure | null>(null)
  const [missingFonts, setMissingFonts] = useState<FontRef[]>([])

  const figma = useFigmaAuth()
  const [theme, setTheme] = useTheme()

  useEffect(() => {
    document.title = 'morphyn studio'
  }, [])
  const [preset, setPreset] = useState<PresetName>('soft')
  const [overrides, setOverrides] = useState<Partial<MotionConfig>>({})
  const [film, setFilm] = useState<FilmConfig>(DEFAULT_FILM)
  const [fps, setFps] = useState(60)
  const [motionBlur, setMotionBlur] = useState(1)
  const [container, setContainer] = useState<Container>('mp4')
  const [loopMode, setLoopMode] = useState<'off' | 'return'>('off')
  /** Which preset the pointer is over. Drives the preview without committing. */
  /** True while the pointer is anywhere in the motion nav. Drives play/stop
   *  only; the preview always demonstrates the selected preset. */
  const [motionNavHovered, setMotionNavHovered] = useState(false)
  const [job, setJob] = useState<ExportJob | null>(null)
  /** True while we are leaving for Figma, so beforeunload does not fire on sign-in. */
  const oauthLeavingRef = useRef(false)

  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const reducedMotion = useReducedMotion()

  /** Built once: the empty state's skeleton never changes.
   */
  const emptyScenes = useMemo(() => framesScenes(theme), [theme])

  /**
   * The empty state's own motion. Short holds so it keeps moving, a spring on
   * the morph so the rise settles rather than stops, and heavy overlap so the
   * five beats read as one continuous loop instead of five separate moves.
   */
  const emptyMotion = useMemo(() => {
    /** The travelling beats: short holds so the loop keeps moving. */
    const flow: MotionConfig = {
      ...PRESETS.soft.config,
      holdBefore: 200,
      holdAfter: 260,
      morphDuration: 560,
      enterDuration: 320,
      exitDuration: 200,
      morphEasing: 'spring',
      enterEasing: 'out',
      stagger: 20,
      maxStaggerSpread: 140,
      morphLead: 40,
      enterOverlap: 0.5,
      camera: 0,
      crossBlur: 4,
      enterLift: 6,
    }

    /**
     * The click. A press is 100-160ms of travel with no hold either side; at
     * the flow tempo the button took most of a second to compress, which reads
     * as a resize rather than as being clicked. Down is faster than up, and up
     * carries the spring, which is how a real button releases.
     */
    const press: MotionConfig = {
      ...flow,
      holdBefore: 0,
      holdAfter: 0,
      morphDuration: 110,
      morphEasing: 'out',
      stagger: 0,
      maxStaggerSpread: 0,
      morphLead: 0,
      crossBlur: 0,
    }

    const release: MotionConfig = {
      ...press,
      holdAfter: 120,
      morphDuration: 190,
      morphEasing: 'spring',
    }

    // 0:paste 1:paste 2:reveal 3:press-down 4:release 5:reset
    return (step: number) => (step === 3 ? press : step === 4 ? release : flow)
  }, [])

  const leftPanel = usePanel(304)
  const rightPanel = usePanel(300)
  const leftPeek = usePeekHandlers(leftPanel)
  const rightPeek = usePeekHandlers(rightPanel)

  const motion = useMemo<MotionConfig>(() => {
    const base = { ...PRESETS[preset].config, ...overrides }
    return reducedMotion ? reduceConfig(base) : base
  }, [preset, overrides, reducedMotion])

  const timeline = useMemo(() => {
    if (!before || !after) return null
    return buildTimeline(before, after, motion)
  }, [before, after, motion])

  // The return leg is a real after-to-before timeline, not the forward one
  // played backwards, so the easing still points the right way coming home.
  const loop = useMemo(() => {
    if (!timeline) return null
    const back =
      loopMode === 'return' && before && after ? buildTimeline(after, before, motion) : null
    return makeLoop(timeline, back)
  }, [timeline, loopMode, before, after, motion])

  /** The full clip length, both legs. Guarded so division is always safe. */
  const loopDuration = loop?.duration ?? 0

  /**
   * The shortest the clip can be: everything except the final hold. Trimming
   * into the motion itself would cut the transition mid-flight, which is never
   * what "end the video here" means.
   */
  const minEnd = useMemo(() => {
    if (!loop) return 0
    const back = loop.back ? loop.back.duration : 0
    return Math.round(loop.forward.transitionEnd + back)
  }, [loop])

  /** Setting a total end time resolves to the only slack there is: the hold. */
  const setClipEnd = useCallback(
    (endMs: number) => {
      if (!loop) return
      const back = loop.back ? loop.back.duration : 0
      const hold = Math.max(0, Math.round(endMs - loop.forward.transitionEnd - back))
      setOverrides((o) => ({ ...o, holdAfter: hold }))
    },
    [loop],
  )

  /**
   * Where motion actually happens, per leg. With a return pass there are two
   * such windows, and showing only the first made the strip read as if the
   * clip ended halfway.
   */
  const phaseBands = useMemo(() => {
    if (!loop) return []
    const bands = [
      { start: loop.forward.transitionStart, end: loop.forward.transitionEnd },
    ]
    if (loop.back) {
      bands.push({
        start: loop.forward.duration + loop.back.transitionStart,
        end: loop.forward.duration + loop.back.transitionEnd,
      })
    }
    return bands
  }, [loop])

  const stats = useMemo(() => (timeline ? summarizeMatch(timeline.match) : null), [timeline])

  /* ------------------------------------------------------------- scene load */

  useEffect(() => {
    try {
      sessionStorage.removeItem(FRAMES_KEY)
      sessionStorage.removeItem(OAUTH_KEY)
    } catch {
      /* nothing was stored, so nothing to clear */
    }
  }, [])

  const beforeLink = useMemo(() => readFrameLink(beforeUrl), [beforeUrl])
  const afterLink = useMemo(() => readFrameLink(afterUrl), [afterUrl])

  /** Both links read as frames, and there is a credential to read them with. */
  const canGenerate =
    !loading && figma.connected && beforeLink.state === 'ok' && afterLink.state === 'ok'

  /**
   * The one line under the primary action. It names the single thing standing
   * between the user and a clip, in the order those things have to be dealt
   * with, and falls back to how you get a link at all. Problems with a specific
   * link are reported at that field instead, so this never repeats them.
   */
  const guidance = useMemo(() => {
    if (loading) return 'The two frames are on their way.'
    if (!figma.checked) return 'Checking your Figma connection.'
    if (!figma.connected) {
      if (figma.mode !== 'oauth') {
        return 'This server needs a Figma token before it can read frames. See the foot of this panel.'
      }
      // Never ask for the links again once they are already good, which is the
      // usual shape of an expired session: the work is done, the access is not.
      return beforeLink.state === 'ok' && afterLink.state === 'ok'
        ? 'Connect Figma at the foot of this panel to read these frames.'
        : 'Connect Figma at the foot of this panel, then paste a link to each frame.'
    }
    if (beforeLink.state === 'ok' && afterLink.state === 'empty') return 'Add the after frame.'
    if (afterLink.state === 'ok' && beforeLink.state === 'empty') return 'Add the before frame.'
    return 'In Figma, right-click a frame and choose Copy link to selection.'
  }, [loading, figma.checked, figma.connected, figma.mode, beforeLink.state, afterLink.state])

  /** Signing in navigates away, so anything typed has to be put somewhere first. */
  const connectFigma = useCallback(() => {
    oauthLeavingRef.current = true
    try {
      sessionStorage.setItem(OAUTH_KEY, '1')
      sessionStorage.setItem(FRAMES_KEY, JSON.stringify({ before: beforeUrl, after: afterUrl }))
    } catch {
      /* the round trip still works, it just comes back empty */
    }
    figma.connect()
  }, [beforeUrl, afterUrl, figma.connect])

  const adoptScenes = useCallback(async (a: Scene, b: Scene) => {
    const report = await loadFonts([...a.fonts, ...b.fonts])
    setMissingFonts(report.missing)
    setError(null)
    setBefore(a)
    setAfter(b)
    setTime(0)
    setPlaying(true)
  }, [])

  const generate = useCallback(async () => {
    const from = readFrameLink(beforeUrl)
    const to = readFrameLink(afterUrl)
    if (from.state !== 'ok' || to.state !== 'ok') return false

    // The normalized hrefs, not the raw fields: a link pasted without its
    // scheme is accepted here and would be refused by the server's parser.
    const hrefs = { before: from.href, after: to.href }

    setLoading(true)
    setError(null)
    setJob(null)
    if (before?.id.startsWith('demo:')) setLoopMode('off')

    try {
      // Labelled per side so a failure names which link is at fault rather
      // than leaving the user to guess between two near-identical URLs.
      const [a, b] = await Promise.all(
        (['before', 'after'] as const).map(async (which) => {
          const data = await postJson<{ scene: Scene }>(
            appPath('/api/scene'),
            { url: hrefs[which] },
            { label: `${which} frame` },
          )
          return data.scene
        }),
      )
      await adoptScenes(a, b)
      return true
    } catch (err) {
      const failure = toFailure(err)
      if (failure.status === 401) {
        // Only the client can tell an expired session from never having signed
        // in, because only the client knows what it believed a moment ago.
        figma.reportUnauthorized()
        setError(credentialFailure(figma.mode, failure))
      } else {
        setError(failure)
      }
      setBefore(null)
      setAfter(null)
      return false
    } finally {
      setLoading(false)
    }
  }, [before, beforeUrl, afterUrl, adoptScenes, figma.mode, figma.reportUnauthorized])

  const loadDemo = useCallback(async (id: DemoSample = 'logos') => {
    if (id !== demoSample) setDemoSample(id)
    writeDemoSample(id)
    setLoopMode('return')
    const { before: a, after: b } = sampleScenes(id)
    await adoptScenes(a, b)
  }, [adoptScenes, demoSample])

  /* -------------------------------------------------------------- playback */

  const rafRef = useRef<number>(0)
  const lastRef = useRef<number>(0)

  useEffect(() => {
    if (!playing || !timeline) return

    lastRef.current = performance.now()
    const tick = (now: number) => {
      const delta = now - lastRef.current
      lastRef.current = now
      setTime((prev) => {
        const next = prev + delta
        return next >= loopDuration ? 0 : next
      })
      rafRef.current = requestAnimationFrame(tick)
    }

    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [playing, loopDuration])

  /* -------------------------------------------------------------- keyboard */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A keydown's target is not always an Element. With nothing focused it
      // can be the document itself, which has no tagName or getAttribute.
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return
      // The scrub and the sliders own the arrow keys while they hold focus.
      if (target?.getAttribute('role') === 'slider' && e.key.startsWith('Arrow')) return
      if (!timeline) return

      const frame = 1000 / fps

      if (e.code === 'Space') {
        e.preventDefault()
        setPlaying((p) => !p)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setPlaying(false)
        setTime((t) => Math.max(0, t - (e.shiftKey ? frame * 10 : frame)))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        setPlaying(false)
        setTime((t) => Math.min(loopDuration, t + (e.shiftKey ? frame * 10 : frame)))
      } else if (e.key === 'Home') {
        e.preventDefault()
        setTime(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        setPlaying(false)
        setTime(loopDuration)
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [timeline, fps, loopDuration])

  /* ------------------------------------------------------------ preview fit */

  const stageRef = useRef<HTMLDivElement>(null)
  const [displayScale, setDisplayScale] = useState(0.4)
  const size = useMemo(() => filmSize(film), [film])

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return

    const measure = () => {
      const rect = el.getBoundingClientRect()
      const pad = 56
      const scale = Math.min((rect.width - pad) / size.width, (rect.height - pad) / size.height, 1)
      setDisplayScale(Math.max(0.05, scale))
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [size])

  /* ---------------------------------------------------------------- scrub */

  const scrubRef = useRef<HTMLDivElement>(null)

  const scrubTo = useCallback(
    (clientX: number) => {
      const el = scrubRef.current
      if (!el || !timeline) return
      const rect = el.getBoundingClientRect()
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      setTime(ratio * loopDuration)
    },
    // loopDuration changes the moment Loop is switched on. Omitting it here
    // pinned the scrub to the forward leg's length, so the return half of the
    // clip was unreachable by dragging.
    [timeline, loopDuration],
  )

  /* --------------------------------------------------------------- export */

  // Drives the export toss. The sheet remounts by key so its animation replays,
  // while the button keeps its identity (and its focus) and is restarted by
  // dropping the attribute for one frame.
  const [tossId, setTossId] = useState(0)
  const [recoiling, setRecoiling] = useState(false)

  const fireToss = useCallback(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    setTossId((id) => id + 1)
    setRecoiling(false)
    requestAnimationFrame(() => setRecoiling(true))
  }, [])

  /** True while the pointer is over a busy export button, offering the cancel. */
  const [cancelArmed, setCancelArmed] = useState(false)

  const cancelExport = useCallback(async () => {
    if (!job) return
    try {
      await postJson(appPath(`/api/export/${job.id}/cancel`), {}, { label: 'cancel' })
    } catch (err) {
      setError(toFailure(err))
    }
  }, [job])

  /** Return to the empty state. The links stay so it is one click to rebuild. */
  const closePreview = useCallback(() => {
    setPlaying(false)
    setTime(0)
    setJob(null)
    setBefore(null)
    setAfter(null)
    setMissingFonts([])
    setLoopMode('off')
  }, [])

  const startExport = useCallback(async () => {
    if (!before || !after || !timeline || !loop) return
    setJob(null)
    setError(null)

    try {
      const data = await postJson<{ job: ExportJob }>(
        appPath('/api/export'),
        {
          payload: { before, after, motion, film, loop: loopMode === 'return' },
          fps,
          motionBlur,
          width: size.width,
          height: size.height,
          durationMs: loop.duration,
          container,
          origin: window.location.origin,
          name: `${before.name}-to-${after.name}`,
        },
        { label: 'export' },
      )
      setJob(data.job)
    } catch (err) {
      setError(toFailure(err))
    }
  }, [before, after, timeline, motion, film, fps, motionBlur, size, container])

  // A Download button is only honest while it points at a file that still
  // matches the settings on screen. Anything that would change the output
  // invalidates it and the button goes back to Export. Serialized rather than
  // listed as object deps, because the config objects are rebuilt each render
  // and would otherwise invalidate on every keystroke.
  const outputKey = JSON.stringify({
    b: before?.id,
    a: after?.id,
    motion,
    film,
    fps,
    motionBlur,
    w: size.width,
    h: size.height,
    container,
  })
  const settledKey = useRef(outputKey)

  useEffect(() => {
    if (settledKey.current === outputKey) return
    settledKey.current = outputKey
    setJob((current) => (current?.status === 'done' ? null : current))
  }, [outputKey])

  useEffect(() => {
    if (!job || SETTLED.includes(job.status as (typeof SETTLED)[number])) return
    const id = setInterval(async () => {
      try {
        const res = await fetch(appPath(`/api/export/${job.id}`))
        const data = await res.json()
        if (res.ok) setJob(data.job)
      } catch {
        /* transient; the next tick retries */
      }
    }, 500)
    return () => clearInterval(id)
  }, [job])

  const estimatedFrames = loop ? Math.round((loop.duration / 1000) * fps * motionBlur) : 0
  const SETTLED = ['done', 'error', 'cancelled'] as const
  const busy = !!job && !SETTLED.includes(job.status as (typeof SETTLED)[number])

  const dirtyWork =
    Boolean(resume) ||
    Boolean(beforeUrl.trim() || afterUrl.trim() || (before && after) || busy)

  useEffect(() => {
    if (resume) return
    writeStudioSession({
      before: beforeUrl,
      after: afterUrl,
      hasTimeline: Boolean(before && after),
      exportInFlight: busy,
    })
  }, [beforeUrl, afterUrl, before, after, busy, resume])

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (oauthLeavingRef.current) return
      if (!dirtyWork) return
      e.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirtyWork])

  const keepResume = useCallback(() => {
    if (!resume) return
    const next = resume
    setBeforeUrl(next.before)
    setAfterUrl(next.after)
    setResume(null)
    if (next.hasTimeline && !next.before.trim() && !next.after.trim()) {
      void loadDemo()
    }
  }, [resume, loadDemo])

  const closeResume = useCallback(() => {
    setResume(null)
    setBeforeUrl('')
    setAfterUrl('')
    writeStudioSession(emptySession())
  }, [])

  // Frame hairlines on the scrub, spaced as a percentage so they stay correct
  // as the panel resizes. Clamped so a long timeline doesn't render a solid
  // block of lines that reads as noise rather than frames.
  const frameStepPercent = useMemo(() => {
    if (!timeline) return 4
    const frames = Math.max(1, (loopDuration / 1000) * fps)
    return Math.max(0.9, 100 / frames)
  }, [timeline, fps, loopDuration])

  /* ----------------------------------------------------------------- view */

  return (
    <div className="studio">
      {leftPanel.collapsed ? (
        <PanelRail side="left" panel={leftPanel} label="Frames" />
      ) : null}

      <aside
        className={`panel panel--left${leftPanel.collapsed ? ' panel--floating' : ''}`}
        style={{ width: `${leftPanel.width}px` }}
        data-peek={leftPanel.peeking ? 'true' : 'false'}
        {...(leftPanel.collapsed ? leftPeek : {})}
      >
        <div className="brand">
          <h1 className="brand__id" aria-label="morphyn">
            <Wordmark href={appPath('/')} />
          </h1>
          <ThemeToggle theme={theme} onToggle={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))} />
        </div>

        <Section
          title="Frames"
          collapsible={false}
          summary={before && after ? `${before.name} \u2192 ${after.name}` : 'Not set'}
        >
          <p className="lede">Link the same screen twice: before your change, and after it.</p>
          <form
            // The studio does its own validation and says so in its own words.
            // Native validation reported a bad link in a browser bubble and
            // cancelled the submit, so nothing in the app ever heard about it.
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              void generate()
            }}
          >
            <FrameField
              id="before-url"
              label="Before"
              placeholder="figma.com/design/…?node-id=1-234"
              value={beforeUrl}
              settled={!!stashed.before}
              invite
              onChange={setBeforeUrl}
            />
            <FrameField
              id="after-url"
              label="After"
              placeholder="figma.com/design/…?node-id=5-678"
              value={afterUrl}
              settled={!!stashed.after}
              onChange={setAfterUrl}
            />
            <button
              type="submit"
              className={`btn btn--primary btn--block${loading ? ' btn--busy' : ''}`}
              disabled={!canGenerate}
              aria-busy={loading || undefined}
              aria-describedby="generate-guidance"
            >
              <GenerateBusy loading={loading} />
            </button>
          </form>
          <p className="hint" id="generate-guidance">
            {guidance}
          </p>
        </Section>

        <div aria-live="assertive" aria-atomic="true">
          {error ? (
            <Section>
              <div className="notice notice--error" role="alert">
                <p className="notice__title">{error.title}</p>
                <p className="notice__detail">{error.detail}</p>
                {error.hint ? <p className="notice__hint">{error.hint}</p> : null}
                {/* The server works out whether this is fixable by signing in
                    and hands back the route to do it, so the failure can carry
                    its own remedy instead of describing one. */}
                {error.connect ? (
                  <button type="button" className="notice__action" onClick={connectFigma}>
                    Connect Figma
                  </button>
                ) : error.retryable ? (
                  <button
                    type="button"
                    className="notice__action"
                    onClick={() => {
                      setError(null)
                      void generate()
                    }}
                    disabled={!canGenerate}
                  >
                    Try again
                  </button>
                ) : null}
              </div>
            </Section>
          ) : null}
        </div>

        {stats ? (
          <Section
            title="What changed"
            defaultOpen={false}
            summary={stats ? `${stats.matched} morphed, ${stats.entered} added` : undefined}
          >
            <Rows>
              <Row label="Morphed" value={stats.matched} />
              <Row label="Added" value={stats.entered} />
              <Row label="Removed" value={stats.exited} />
              <Row label="Moved" value={stats.moved} />
              <Row label="Resized" value={stats.resized} />
              <Row label="Recoloured" value={stats.recolored} />
              <Row label="Retyped" value={stats.retyped} />
            </Rows>
            {stats.matched === 0 ? (
              <p className="hint">
                Nothing matched between the two frames. They may be unrelated designs, or the
                before frame may have been rebuilt rather than edited.
              </p>
            ) : null}
          </Section>
        ) : null}

        {missingFonts.length ? (
          <Section
            title="Fonts"
            defaultOpen={false}
            summary={`${missingFonts.length} substituted`}
          >
            <div className="notice notice--warn">
              {missingFonts.length} face{missingFonts.length === 1 ? '' : 's'} arrived as stand-ins:{' '}
              {missingFonts.slice(0, 4).map(describeFont).join(', ')}
              {missingFonts.length > 4 ? '…' : ''}. Metrics will differ from Figma.
            </div>
          </Section>
        ) : null}

        {before?.warnings.length || after?.warnings.length ? (
          <Section title="Notes">
            {[...new Set([...(before?.warnings ?? []), ...(after?.warnings ?? [])])].map((w) => (
              <div key={w} className="notice notice--warn">
                {w}
              </div>
            ))}
          </Section>
        ) : null}

        {/* Last, and pinned there. The panel's standing answer to "am I
            connected", level with the export action on the opposite panel.
            The coffee line sits under it on purpose: a credit, not a peer
            of Connect Figma, and never on the stage or next to Export. */}
        <div className="panelfoot">
          <FigmaConnection figma={figma} onConnect={connectFigma} />
          <BuyCoffee />
        </div>
      </aside>

      {leftPanel.docked ? (
        <Resizer side="left" panel={leftPanel} ariaLabel="Resize the frames panel" />
      ) : null}

      <main className="stagearea">
        <div className="stage-wrap" ref={stageRef}>
          {timeline ? (
            <div
              className="stage-frame"
              style={{
                width: `${size.width * displayScale}px`,
                height: `${size.height * displayScale}px`,
              }}
            >
              {before?.id.startsWith('demo:') ? (
                <DemoPicker
                  variant="dock"
                  selected={demoSample}
                  onSelect={(id) => void loadDemo(id)}
                />
              ) : null}
              <button
                type="button"
                className="stage-close"
                onClick={closePreview}
                aria-label="Close the preview"
                title="Close the preview"
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M3 3l6 6M9 3l-6 6" />
                </svg>
              </button>
              <Film
                loop={loop!}
                time={time}
                config={film}
                displayScale={displayScale}
                disableCamera={reducedMotion}
              />
              <RenderOverlay
                status={job?.status ?? null}
                progress={job?.progress ?? 0}
                reducedMotion={reducedMotion}
              />
            </div>
          ) : (
            <div className="empty">
              {/* The skeleton is the explanation. Describing a morph in prose
                  is far weaker than showing one, and clicking it goes straight
                  to the real thing. */}
              <button
                type="button"
                className="empty__preview"
                onClick={() => void loadDemo('logos')}
                aria-label="Watch the demo morph"
              >
                <PresetPreview
                  preset={preset}
                  playing
                  reducedMotion={reducedMotion}
                  cardRadius={16}
                  scenes={emptyScenes}
                  config={emptyMotion}
                />
              </button>
              <strong>Animate what changed between two frames</strong>
              <p>
                morphyn compares a before and after frame from Figma and turns the difference
                into a clip you can export.
              </p>
              {/*
                Two ways in, deliberately the same size and shape. The demo runs
                with no credential at all, so it is the only way a first-time
                visitor can see the product work before being asked to authorise
                anything, and reading as a footnote made that path easy to miss.
                Pasting still leads, but on a tinted fill rather than the solid
                accent: the accent belongs to Generate, and spending it here
                would put two competing primaries on one screen.
              */}
              <div className="empty__ways">
                <button
                  ref={pasteBtnRef}
                  type="button"
                  className="btn btn--lead"
                  aria-haspopup="dialog"
                  aria-expanded={pasteOpen}
                  onClick={() => setPasteOpen(true)}
                >
                  Paste your frames
                </button>
                <WatchDemo
                  selected={demoSample}
                  onWatch={() => void loadDemo('logos')}
                  onPick={(id) => void loadDemo(id)}
                />
              </div>
            </div>
          )}
        </div>

        <div className="transport">
          <div className="deck">
          <button
            className="deck__btn"
            onClick={() => setPlaying((p) => !p)}
            disabled={!timeline}
            aria-label={playing ? 'Pause' : 'Play'}
            title={playing ? 'Pause (Space)' : 'Play (Space)'}
          >
            {playing ? PAUSE_ICON : PLAY_ICON}
          </button>
          <button
            className="deck__btn"
            onClick={() => {
              setTime(0)
              setPlaying(true)
            }}
            disabled={!timeline}
            aria-label="Jump to start"
            title="Jump to start (Home)"
          >
            {RESTART_ICON}
          </button>

          <span className="deck__rule" aria-hidden="true" />

          <div
            className="scrub"
            ref={scrubRef}
            role="slider"
            tabIndex={0}
            aria-label="Timeline position"
            aria-valuemin={0}
            aria-valuemax={Math.round(loop?.duration ?? 0)}
            aria-valuenow={Math.round(time)}
            aria-valuetext={formatTime(time)}
            style={{ ['--frame-step' as string]: `${frameStepPercent}%` }}
            onPointerDown={(e) => {
              if (!timeline) return
              e.currentTarget.setPointerCapture(e.pointerId)
              setPlaying(false)
              scrubTo(e.clientX)
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) scrubTo(e.clientX)
            }}
            onKeyDown={(e) => {
              if (!timeline) return
              const frame = 1000 / fps
              if (e.key === 'ArrowLeft') {
                e.preventDefault()
                setPlaying(false)
                setTime((t) => Math.max(0, t - (e.shiftKey ? frame * 10 : frame)))
              } else if (e.key === 'ArrowRight') {
                e.preventDefault()
                setPlaying(false)
                setTime((t) => Math.min(loopDuration, t + (e.shiftKey ? frame * 10 : frame)))
              }
            }}
          >
            <div className="scrub__frames" />
            {phaseBands.map((band, i) => (
              <div
                key={i}
                className="scrub__phase"
                style={{
                  left: `${(band.start / loopDuration) * 100}%`,
                  width: `${((band.end - band.start) / loopDuration) * 100}%`,
                }}
              />
            ))}
            <div
              className="scrub__fill"
              style={{ width: `${loopDuration ? (time / loopDuration) * 100 : 0}%` }}
            />
            {loop ? (
              <div className="scrub__head" style={{ left: `${(time / loopDuration) * 100}%` }} />
            ) : null}
          </div>

          <span className="deck__rule" aria-hidden="true" />

          <span className="timecode">
            <b>{formatTime(time)}</b>
            <span>/ {formatTime(loop?.duration ?? 0)}</span>
          </span>
          </div>
        </div>
      </main>

      {rightPanel.docked ? (
        <Resizer side="right" panel={rightPanel} ariaLabel="Resize the settings panel" />
      ) : null}

      {rightPanel.collapsed ? (
        <PanelRail side="right" panel={rightPanel} label="Settings" />
      ) : null}

      <aside
        className={`panel panel--right${rightPanel.collapsed ? ' panel--floating' : ''}`}
        style={{ width: `${rightPanel.width}px` }}
        data-peek={rightPanel.peeking ? 'true' : 'false'}
        {...(rightPanel.collapsed ? rightPeek : {})}
      >
        <div className="brand">
          <h2 className="brand__title">Settings</h2>
        </div>

        <Accordion defaultOpen="Motion">
        <Section
          title="Motion"
          summary={`${PRESETS[preset].label} \u00b7 ${motion.morphDuration}ms`}
        >
          <PresetPreview
            preset={preset}
            playing={motionNavHovered}
            reducedMotion={reducedMotion}
          />
          <Segmented
            label="Motion preset"
            value={preset}
            onHover={(v) => setMotionNavHovered(v !== null)}
            onChange={(value) => {
              setPreset(value)
              setOverrides({})
            }}
            options={(Object.keys(PRESETS) as PresetName[]).map((key) => ({
              value: key,
              label: PRESETS[key].label,
            }))}
          />

          <div className="stack" style={{ marginTop: 14 }}>
            <Slider
              label="Morph"
              unit="ms"
              min={200}
              max={1600}
              step={10}
              value={motion.morphDuration}
              onChange={(v) => setOverrides((o) => ({ ...o, morphDuration: v }))}
            />
            <Slider
              label="Stagger"
              unit="ms"
              min={0}
              max={90}
              step={1}
              value={motion.stagger}
              onChange={(v) => setOverrides((o) => ({ ...o, stagger: v }))}
            />
            <Slider
              label="Enter overlap"
              min={0}
              max={1}
              step={0.01}
              value={motion.enterOverlap}
              onChange={(v) => setOverrides((o) => ({ ...o, enterOverlap: v }))}
            />
          </div>

          <Disclosure label="Advanced" tone="peer">
            <div className="stack">
            <Slider
              label="Camera"
              min={0}
              max={1}
              step={0.05}
              value={motion.camera}
              onChange={(v) => setOverrides((o) => ({ ...o, camera: v }))}
            />
            <Slider
              label="Crossfade blur"
              unit="px"
              min={0}
              max={20}
              step={0.5}
              value={motion.crossBlur}
              onChange={(v) => setOverrides((o) => ({ ...o, crossBlur: v }))}
            />
            <Slider
              label="Hold before"
              unit="ms"
              min={0}
              max={2000}
              step={20}
              value={motion.holdBefore}
              onChange={(v) => setOverrides((o) => ({ ...o, holdBefore: v }))}
            />
            <Slider
              label="Hold after"
              unit="ms"
              min={0}
              max={2500}
              step={20}
              value={motion.holdAfter}
              onChange={(v) => setOverrides((o) => ({ ...o, holdAfter: v }))}
            />
            </div>
          </Disclosure>

          {reducedMotion ? (
            <div className="notice notice--warn" style={{ marginTop: 12 }}>
              Your system asked for less motion, so the preview damps travel and camera. The export
              still uses your full settings.
            </div>
          ) : null}
        </Section>

        <Section
          title="Timing"
          defaultOpen={false}
          summary={`${formatTime(loopDuration)} \u00b7 ${loopMode === 'return' ? 'Loop' : 'Linear'}`}
        >
          <Rows>
            <Row
              label="Ends at"
              value={
                <NumberField
                  label="Clip end"
                  value={loop?.duration ?? 0}
                  min={minEnd}
                  max={minEnd + 6000}
                  step={100}
                  format={(v) => formatTime(v)}
                  parse={(text) => {
                    const n = Number.parseFloat(text.replace(/[^0-9.]/g, ''))
                    return Number.isFinite(n) ? n * 1000 : null
                  }}
                  onChange={setClipEnd}
                />
              }
            />
          </Rows>

          <div className="stack">
            <Slider
              label="Final hold"
              value={motion.holdAfter}
              min={0}
              max={4000}
              step={20}
              unit="ms"
              onChange={(v) => setOverrides((o) => ({ ...o, holdAfter: v }))}
            />
          </div>

          <div style={{ height: 12 }} />

          <div className="field">
            <label htmlFor="loop-mode">Loop</label>
          </div>
          <Segmented
            label="Loop"
            value={loopMode}
            options={[
              { value: 'off', label: 'Linear' },
              { value: 'return', label: 'Loop' },
            ]}
            onChange={(v) => setLoopMode(v as 'off' | 'return')}
          />
          <p className="hint">
            {loopMode === 'return'
              ? 'Plays back to the before state so the clip loops without a cut.'
              : 'The clip ends on the after state and restarts from the beginning.'}
          </p>
        </Section>

        <Section
          title="Frame"
          defaultOpen={false}
          summary={`${film.format} \u00b7 ${size.width}\u00d7${size.height}`}
        >
          <Segmented
            label="Aspect ratio"
            value={film.format}
            onChange={(value) => setFilm((f) => ({ ...f, format: value as FilmFormat }))}
            options={(Object.keys(FORMATS) as FilmFormat[]).map((key) => ({
              value: key,
              label: FORMATS[key].label,
              title: FORMATS[key].hint,
            }))}
          />
          <p className="hint">
            {FORMATS[film.format].hint} Output <span className="num">{size.width}×{size.height}</span>.
          </p>

          <div style={{ marginTop: 16 }}>
            <ColorField
              label="Backdrop"
              value={film.background}
              onChange={(v) => setFilm((f) => ({ ...f, background: v }))}
            />
            <div className="stack" style={{ marginBottom: 4 }}>
              <Slider
                label="Padding"
                min={0}
                max={0.24}
                step={0.005}
                value={film.padding}
                onChange={(v) => setFilm((f) => ({ ...f, padding: v }))}
              />
              <Slider
                label="Corner radius"
                unit="px"
                min={0}
                max={40}
                step={1}
                value={film.cardRadius}
                onChange={(v) => setFilm((f) => ({ ...f, cardRadius: v }))}
              />
            </div>
            <Switch
              label="Drop shadow"
              checked={film.shadow}
              onChange={(v) => setFilm((f) => ({ ...f, shadow: v }))}
            />
            {film.shadow ? (
              <div className="stack" style={{ marginTop: 8 }}>
                <Slider
                  label="Shadow"
                  min={0}
                  max={1}
                  step={0.01}
                  value={film.shadowAmount}
                  format={(v) => v.toFixed(2)}
                  onChange={(v) => setFilm((f) => ({ ...f, shadowAmount: v }))}
                />
              </div>
            ) : null}
            <Switch
              label="Before and after labels"
              checked={film.showLabels}
              onChange={(v) => setFilm((f) => ({ ...f, showLabels: v }))}
            />
            {film.showLabels ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
                <input
                  className="input"
                  type="text"
                  aria-label="Before label text"
                  placeholder="Before"
                  value={film.labelBefore}
                  onChange={(e) => setFilm((f) => ({ ...f, labelBefore: e.target.value }))}
                />
                <input
                  className="input"
                  type="text"
                  aria-label="After label text"
                  placeholder="After"
                  value={film.labelAfter}
                  onChange={(e) => setFilm((f) => ({ ...f, labelAfter: e.target.value }))}
                />
              </div>
            ) : null}
            {film.showLabels ? (
              <div style={{ marginTop: 10 }}>
                <ColorField
                  label="Label colour"
                  value={film.labelColor}
                  onChange={(v) => setFilm((f) => ({ ...f, labelColor: v }))}
                />
                <div className="stack" style={{ marginTop: 8 }}>
                  <Slider
                    label="Label size"
                    min={9}
                    max={40}
                    step={1}
                    unit="px"
                    value={film.labelSize}
                    onChange={(v) => setFilm((f) => ({ ...f, labelSize: v }))}
                  />
                </div>
              </div>
            ) : null}
          </div>
        </Section>

        <Section
          title="Export"
          defaultOpen={false}
          summary={`${container.toUpperCase()} \u00b7 ${estimatedFrames} frames`}
        >
          <Segmented
            label="Resolution"
            value={String(film.resolution)}
            onChange={(value) => setFilm((f) => ({ ...f, resolution: Number(value) }))}
            options={[
              { value: '1080', label: 'HD', title: '1080p on the short edge' },
              { value: '1440', label: '2K', title: '1440p on the short edge' },
              { value: '2160', label: '4K', title: '2160p on the short edge' },
            ]}
          />
          <div style={{ height: 8 }} />
          <Segmented
            label="Container"
            value={container}
            onChange={setContainer}
            options={[
              { value: 'mp4', label: 'MP4', title: 'H.264. Best for posting.' },
              { value: 'webm', label: 'WebM', title: 'VP9. Smaller, web native.' },
              { value: 'prores', label: 'ProRes', title: '10-bit 4:2:2 for editing.' },
              { value: 'gif', label: 'GIF', title: 'For PR descriptions.' },
            ]}
          />
          <div style={{ height: 8 }} />
          <Segmented
            label="Frame rate"
            value={String(fps)}
            onChange={(value) => setFps(Number(value))}
            options={[
              { value: '30', label: '30 fps' },
              { value: '60', label: '60 fps' },
            ]}
          />

          <div style={{ marginTop: 14 }}>
            <Slider
              label="Motion blur"
              min={1}
              max={4}
              step={1}
              ticks={4}
              format={(v) => (v > 1 ? `${v}×` : 'Off')}
              value={motionBlur}
              onChange={setMotionBlur}
            />
            <p className="hint" style={{ marginBottom: 14 }}>
              {motionBlur > 1
                ? `Averages ${motionBlur} sub-frames per output frame, so the render takes about ${motionBlur}× longer.`
                : 'Off is right for most UI work. Fast movers benefit from 2 or 3.'}
            </p>
          </div>

        </Section>
        </Accordion>

          <div className="toss exportbar">
          {/* Tossed sheet. It lives behind the button, so the arc is visible
              on the way out and it simply slides underneath on the way home. */}
          {tossId > 0 ? (
            <span key={tossId} className="toss__sheet" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          ) : null}

          {job?.status === 'done' ? (
            <a
              className="btn btn--primary btn--block"
              href={appPath(`/api/file/${job.id}`)}
              download
              data-recoil={recoiling ? 'true' : 'false'}
              onAnimationEnd={() => setRecoiling(false)}
            >
              Download {container.toUpperCase()}
              {job.bytes ? ` (${formatBytes(job.bytes)})` : ''}
            </a>
          ) : (
            <button
              className="btn btn--primary btn--block"
              onClick={() => {
                if (busy) {
                  void cancelExport()
                  return
                }
                fireToss()
                void startExport()
              }}
              data-recoil={recoiling ? 'true' : 'false'}
              onAnimationEnd={() => setRecoiling(false)}
              onPointerEnter={() => setCancelArmed(true)}
              onPointerLeave={() => setCancelArmed(false)}
              onFocus={() => setCancelArmed(true)}
              onBlur={() => setCancelArmed(false)}
              // Disabled only when there is nothing to export. A busy button
              // is still live, because busy is exactly when cancel matters.
              disabled={!timeline}
              data-busy={busy ? 'true' : 'false'}
              data-armed={busy && cancelArmed ? 'true' : 'false'}
              style={{ ['--job-progress' as string]: `${Math.round((job?.progress ?? 0) * 100)}%` }}
            >
              <span className="btn__label">
                {busy
                  ? cancelArmed
                    ? // The percentage stays on screen while the cancel is
                      // offered, so arming it never hides the fact that the
                      // render is still going.
                      `Cancel · ${Math.round((job?.progress ?? 0) * 100)}%`
                    : job?.status === 'encoding'
                      ? 'Encoding'
                      : `Rendering ${Math.round((job?.progress ?? 0) * 100)}%`
                  : `Export ${estimatedFrames} frames`}
              </span>
            </button>
          )}
        </div>

        <div aria-live="polite" aria-atomic="true">
        {job ? (
          <div style={{ marginTop: 10 }}>
            {job.status === 'cancelled' ? (
              <div className="notice">Export pulled back.</div>
            ) : job.status === 'error' ? (
              <div className="notice notice--error" role="alert">
                <p className="notice__title">The export did not land</p>
                <p className="notice__detail">{job.error}</p>
              </div>
            ) : job.status === 'done' ? null : (
              <div
                className="progress"
                role="progressbar"
                aria-label="Export progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(job.progress * 100)}
              >
                <div className="progress__fill" style={{ width: `${job.progress * 100}%` }} />
              </div>
            )}
          </div>
        ) : null}
        </div>

      </aside>

      <ResumeAsk open={Boolean(resume)} onKeep={keepResume} onClose={closeResume} />
      <PasteFrames
        open={pasteOpen}
        onClose={() => setPasteOpen(false)}
        triggerRef={pasteBtnRef}
        beforeUrl={beforeUrl}
        afterUrl={afterUrl}
        onBeforeUrl={setBeforeUrl}
        onAfterUrl={setAfterUrl}
        onGenerate={generate}
        canGenerate={canGenerate}
        loading={loading}
        guidance={guidance}
        error={error}
        generateLabel={<GenerateBusy loading={loading} />}
        settledBefore={!!stashed.before}
        settledAfter={!!stashed.after}
        onConnect={connectFigma}
        onRetry={() => {
          setError(null)
          void generate()
        }}
      />
    </div>
  )
}
