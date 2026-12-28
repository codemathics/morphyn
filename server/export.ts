/**
 * Offline renderer: deterministic frame capture -> ffmpeg.
 *
 * The browser is driven frame by frame rather than recorded in real time. A
 * screen recording inherits whatever the machine was doing that second; this
 * asks for frame N, waits until the DOM has actually settled on frame N, and
 * only then captures. The result is identical every run, and the render can
 * take as long as it likes without affecting the output's timing.
 *
 * Nothing in here validates a request. By the time a request arrives it has
 * been through server/exportGuard.ts, which is the only thing that constructs
 * an ExportRequest. Keeping the two apart means a new caller cannot reach the
 * renderer without going past the guard.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { copyFile, writeFile } from 'node:fs/promises'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { basename, join, resolve, sep } from 'node:path'
import { chromium, type Browser } from 'playwright'
import { withBase } from './base'

export const CONTAINERS = ['mp4', 'webm', 'prores', 'gif'] as const
export type Container = (typeof CONTAINERS)[number]

/** container -> file extension. ProRes is the only one that differs. */
const EXTENSION: Record<Container, string> = {
  mp4: 'mp4',
  webm: 'webm',
  prores: 'mov',
  gif: 'gif',
}

/**
 * Bounds for everything a caller can dial.
 *
 * Sized to sit above what the studio itself can ask for and well below what
 * hurts: the widest legitimate request is 4K 16:9 at 60fps with 4x motion blur,
 * which is 3840x2160 and roughly 2000 sub-frames. Frames is the product of
 * duration, frame rate and motion blur, so it has to be capped in its own right
 * rather than left to fall out of the three.
 */
export const LIMITS = {
  width: { min: 16, max: 4096 },
  height: { min: 16, max: 4096 },
  fps: { min: 1, max: 120 },
  motionBlur: { min: 1, max: 8 },
  durationMs: { min: 100, max: 60_000 },
  frames: 7200,
} as const

function positiveEnv(name: string, fallback: number): number {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

/**
 * Wall clock ceiling for one render.
 *
 * The frame loop alone cannot enforce this: a page that never reaches
 * __morphReady, or a screenshot that never returns, parks the job outside the
 * loop and holds a Chromium and an ffmpeg open for as long as the process
 * lives. Overridable so the security test can prove the ceiling without waiting
 * out the real one.
 */
const TIMEOUT_MS = positiveEnv('MORPH_EXPORT_TIMEOUT_MS', 10 * 60_000)

/**
 * Concurrency caps. Each job is a Chromium plus an ffmpeg, so these are the
 * difference between a busy server and a wedged machine.
 */
const MAX_ACTIVE = positiveEnv('MORPH_EXPORT_MAX_ACTIVE', 4)
const MAX_ACTIVE_PER_OWNER = positiveEnv('MORPH_EXPORT_MAX_ACTIVE_PER_OWNER', 2)

/** How long a settled job stays retrievable before its entry is dropped. */
const RETENTION_MS = positiveEnv('MORPH_EXPORT_RETENTION_MS', 6 * 60 * 60_000)

/** Hard ceiling on remembered jobs, so a long-lived server cannot grow forever. */
const MAX_REMEMBERED = 500

export interface ExportRequest {
  /** Payload handed to the render page: scenes, motion config, film config. */
  payload: unknown
  fps: number
  /** Sub-frames averaged into each output frame. 1 disables motion blur. */
  motionBlur: number
  width: number
  height: number
  durationMs: number
  container: Container
  /**
   * Where the render page lives.
   *
   * Resolved by the server in exportGuard.ts and never copied from a request
   * body. This string is navigated to in a real headless browser, so a caller
   * that could set it could read any host this machine can reach and collect
   * the answer as video.
   */
  origin: string
  name?: string
}

export interface ExportJob {
  id: string
  /**
   * Opaque owner id. Never sent to a client: in local mode it is the capability
   * the browser holds, so echoing it back would hand it to anyone who can read
   * a job.
   */
  owner: string
  status: 'pending' | 'rendering' | 'encoding' | 'done' | 'error' | 'cancelled'
  /** 0..1 */
  progress: number
  file?: string
  error?: string
  startedAt: number
  finishedAt?: number
  frames: number
  /** Size of the finished file, so the download can state what it is. */
  bytes?: number
  /** Adjustments the server made to the request, phrased for the user. */
  notes?: string[]
}

/** The job as a client is allowed to see it. */
export interface PublicJob {
  id: string
  status: ExportJob['status']
  progress: number
  error?: string
  startedAt: number
  finishedAt?: number
  frames: number
  bytes?: number
  notes?: string[]
}

/**
 * Strip the fields a client has no business holding.
 *
 * The owner id is a capability. The output path is an absolute location on the
 * server's disk, and it used to go out to every poller, which told a stranger
 * the account name of whoever ran the server and where the tree sits.
 */
export function publicJob(job: ExportJob): PublicJob {
  const { id, status, progress, error, startedAt, finishedAt, frames, bytes, notes } = job
  return { id, status, progress, error, startedAt, finishedAt, frames, bytes, notes }
}

/** In-process. Finished jobs outlive it only when a store is set; see below. */
const jobs = new Map<string, ExportJob>()

interface Running {
  controller: AbortController
  /** Set before the abort so the catch can tell a timeout from a user cancel. */
  timedOut: boolean
  timer: ReturnType<typeof setTimeout> | null
}

/** One entry per in-flight job, so a cancel or a timeout can reach the render. */
const running = new Map<string, Running>()

const SETTLED: ExportJob['status'][] = ['done', 'error', 'cancelled']

/** Thrown by the frame loop when a cancel lands, so it is not logged as a fault. */
class Cancelled extends Error {
  constructor() {
    super('Export cancelled')
    this.name = 'Cancelled'
  }
}

/**
 * A failure whose message is fit to show a user.
 *
 * Everything else that escapes the render is reported as one generic sentence,
 * because the alternatives carry absolute paths, ffmpeg's view of the
 * filesystem and Playwright stack traces, none of which a caller should see.
 */
class ExportFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExportFailure'
  }
}

const OUT_DIR = resolve(process.cwd(), 'exports')

/**
 * Where finished renders go when this machine will not be around to serve them.
 *
 * A host that scales to zero throws the disk away minutes after the last
 * request, taking a finished file with it before its owner has clicked
 * download. Pointed at a mounted bucket, the file and a small record of its job
 * outlast the process. Unset, everything stays in exports/ exactly as before.
 *
 * Expiry belongs to the bucket's lifecycle rule, not to this process.
 */
const STORE_DIR = process.env.MORPH_EXPORT_STORE?.trim()
  ? resolve(process.env.MORPH_EXPORT_STORE.trim())
  : null

function recordPath(id: string): string | null {
  return STORE_DIR && /^[a-z0-9]+$/.test(id) ? join(STORE_DIR, `${id}.json`) : null
}

/**
 * Move a finished render into the store. The encode itself stays on local disk:
 * ffmpeg seeks backwards to finish an mp4, which a mounted bucket is bad at.
 * The record goes last, so a record always has a whole file behind it.
 */
async function storeRender(job: ExportJob, localFile: string): Promise<string> {
  const record = recordPath(job.id)
  if (!STORE_DIR || !record) return localFile
  const stored = join(STORE_DIR, basename(localFile))
  try {
    await copyFile(localFile, stored)
    const settled: ExportJob = { ...job, status: 'done', progress: 1, finishedAt: Date.now() }
    await writeFile(record, JSON.stringify({ ...settled, file: basename(stored) }))
  } catch (err) {
    // The render itself is fine. Serve it from here for as long as this machine
    // lasts rather than throwing away minutes of work over a storage fault.
    console.error('[export] could not store the finished file:', err)
    return localFile
  }
  try {
    unlinkSync(localFile)
  } catch {
    /* the stored copy is the one that gets served */
  }
  return stored
}

/** A job finished by an earlier process, if the store still has it. */
function recallJob(id: string): ExportJob | undefined {
  const record = recordPath(id)
  if (!STORE_DIR || !record) return undefined
  try {
    const job = JSON.parse(readFileSync(record, 'utf8')) as ExportJob
    if (!job.file) return undefined
    return { ...job, file: join(STORE_DIR, basename(job.file)) }
  } catch {
    // Missing, expired or half-written all mean the same thing to a caller.
    return undefined
  }
}

/**
 * Constant time compare on owner ids.
 *
 * The id already has to be guessed before this is reached, so this is belt and
 * braces, but an ownership check that leaks its answer through timing is not
 * one worth writing.
 */
function sameOwner(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * The job with this id, if the caller owns it.
 *
 * An id the caller does not own is indistinguishable from one that does not
 * exist, so the endpoint cannot be used to find out which ids are real.
 */
export function getJob(id: string, owner: string | null): ExportJob | undefined {
  // Before the store is touched: a caller with no identity can own nothing, and
  // must not be able to make this process read a bucket.
  if (!owner) return undefined
  const job = jobs.get(id) ?? recallJob(id)
  if (!job || !sameOwner(job.owner, owner)) return undefined
  return job
}

export type CancelOutcome = 'cancelled' | 'settled' | 'unknown'

/**
 * Stop an in-flight export.
 *
 * A job that has already settled reports 'settled' rather than being cancelled:
 * tearing down a finished render would delete the file the user is about to
 * download. A job that is not the caller's reports 'unknown', the same as one
 * that never existed.
 */
export function cancelExport(id: string, owner: string | null): CancelOutcome {
  const job = getJob(id, owner)
  if (!job) return 'unknown'
  const active = running.get(id)
  if (!active || SETTLED.includes(job.status)) return 'settled'
  active.controller.abort()
  return 'cancelled'
}

function activeCount(owner?: string): number {
  let n = 0
  for (const job of jobs.values()) {
    if (SETTLED.includes(job.status)) continue
    if (owner === undefined || sameOwner(job.owner, owner)) n++
  }
  return n
}

/**
 * Forget settled jobs once nobody is plausibly still downloading them.
 *
 * The map used to grow for the life of the process, one entry per export, each
 * holding the whole request's shape. Files are left where they are: exports/ is
 * the user's output directory, not a cache.
 */
function prune(): void {
  const cutoff = Date.now() - RETENTION_MS
  for (const [id, job] of jobs) {
    if (SETTLED.includes(job.status) && (job.finishedAt ?? job.startedAt) < cutoff) {
      jobs.delete(id)
    }
  }
  if (jobs.size <= MAX_REMEMBERED) return
  const settled = [...jobs.values()]
    .filter((job) => SETTLED.includes(job.status))
    .sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt))
  for (const job of settled) {
    if (jobs.size <= MAX_REMEMBERED) break
    jobs.delete(job.id)
  }
}

function ffmpegArgs(req: ExportRequest, inputFps: number, outFile: string): string[] {
  const filters: string[] = []

  if (req.motionBlur > 1) {
    // Average N sub-frames into one, then drop back to the target rate. This
    // is real accumulation blur, not a post-hoc directional smear, so fast
    // movers get the long exposure they'd have on a real camera.
    const weights = Array(req.motionBlur).fill('1').join(' ')
    filters.push(`tmix=frames=${req.motionBlur}:weights=${weights}`)
    filters.push(`fps=${req.fps}`)
  }

  const base = [
    '-y',
    '-f', 'image2pipe',
    '-c:v', 'png',
    '-r', String(inputFps),
    '-i', '-',
  ]

  if (filters.length) base.push('-vf', filters.join(','))

  switch (req.container) {
    case 'webm':
      base.push('-c:v', 'libvpx-vp9', '-crf', '28', '-b:v', '0', '-row-mt', '1', '-pix_fmt', 'yuv420p')
      break
    case 'prores':
      // 4:2:2 10-bit, for handing to an editor without a generation loss.
      base.push('-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le')
      break
    case 'gif':
      base.push(
        '-vf',
        `${filters.length ? filters.join(',') + ',' : ''}split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3`,
      )
      // The -vf above supersedes the earlier one; drop the duplicate.
      if (filters.length) {
        const idx = base.indexOf('-vf')
        base.splice(idx, 2)
      }
      break
    case 'mp4':
    default:
      base.push(
        '-c:v', 'libx264',
        '-preset', 'slow',
        '-crf', '16',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        // Even dimensions are required by yuv420p; the film sizer already
        // guarantees them, but a stray odd value would fail deep inside ffmpeg.
        '-vf', `${filters.length ? filters.join(',') + ',' : ''}scale=trunc(iw/2)*2:trunc(ih/2)*2`,
      )
      if (filters.length) {
        const first = base.indexOf('-vf')
        base.splice(first, 2)
      }
      break
  }

  base.push(outFile)
  return base
}

async function renderFrames(
  req: ExportRequest,
  job: ExportJob,
  onFrame: (png: Buffer) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  let browser: Browser | null = null

  /*
   * Closing the browser is what makes an abort land *outside* the frame loop.
   * The loop checks the signal every iteration, but goto, waitForFunction and
   * screenshot each have their own wait, and a page that never becomes ready
   * would sit in one of those until its own timeout, ignoring both the user's
   * cancel and the wall clock ceiling. Closing makes the pending call reject.
   */
  const onAbort = () => {
    void browser?.close().catch(() => {})
  }
  signal.addEventListener('abort', onAbort, { once: true })

  try {
    if (signal.aborted) throw new Cancelled()

    browser = await chromium.launch({
      args: [
        // Deterministic rasterization across runs and machines.
        '--force-color-profile=srgb',
        '--disable-lcd-text',
        '--font-render-hinting=none',
        '--hide-scrollbars',
        '--disable-background-timer-throttling',
      ],
    })
    // The launch can outlast an abort that arrived while it was starting, in
    // which case onAbort found nothing to close.
    if (signal.aborted) throw new Cancelled()

    const context = await browser.newContext({
      viewport: { width: req.width, height: req.height },
      deviceScaleFactor: 1,
      // The film composes its own backdrop; a white page would show at the
      // edges during the first frame.
      colorScheme: 'dark',
      reducedMotion: 'no-preference',
    })

    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))

    try {
      await page.goto(`${req.origin}${withBase('/render')}`, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => typeof (window as any).__morphInit === 'function', {
        timeout: 15000,
      })
    } catch {
      if (signal.aborted) throw new Cancelled()
      // The origin is the server's own, so this is the studio being down rather
      // than anything the caller got wrong. Naming the URL would print an
      // internal address, so it says what to do instead.
      throw new ExportFailure(
        'The render page did not load, so nothing could be captured. Check that the studio web server is running.',
      )
    }

    const ready = await page.evaluate(
      async (payload) => await (window as any).__morphInit(payload),
      req.payload,
    )
    if (ready && typeof ready === 'object' && (ready as any).error) {
      throw new ExportFailure('The render page could not use those scenes, so the export was stopped.')
    }

    // Fonts must be resolved before the first capture, otherwise frame 1 shows
    // a fallback face and the video opens on the wrong typography.
    try {
      await page.waitForFunction(() => (window as any).__morphReady === true, { timeout: 30000 })
    } catch {
      if (signal.aborted) throw new Cancelled()
      throw new ExportFailure('The render page never finished preparing the first frame.')
    }

    const inputFps = req.fps * req.motionBlur
    const total = Math.max(1, Math.round((req.durationMs / 1000) * inputFps))
    job.frames = total

    for (let i = 0; i < total; i++) {
      if (signal.aborted) throw new Cancelled()
      const time = (i / inputFps) * 1000
      await page.evaluate((t) => (window as any).__morphSeek(t), time)
      // Wait for the frame the seek produced to be committed to the compositor
      // before capturing, rather than assuming a fixed delay is enough.
      await page.evaluate(
        () =>
          new Promise<void>((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r())),
          ),
      )

      const png = await page.screenshot({ type: 'png', animations: 'disabled' })
      await onFrame(png)

      job.progress = (i + 1) / total
    }

    if (errors.length) {
      console.warn('[export] page errors:', errors.slice(0, 3).join(' | '))
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    await browser?.close().catch(() => {})
  }
}

export type StartResult =
  | { ok: true; job: ExportJob }
  | { ok: false; status: number; error: string }

export function startExport(
  req: ExportRequest,
  owner: string,
  notes: string[] = [],
): StartResult {
  prune()

  if (activeCount() >= MAX_ACTIVE) {
    return {
      ok: false,
      status: 429,
      error: 'The studio is running as many exports as it can right now. Try again in a moment.',
    }
  }
  if (activeCount(owner) >= MAX_ACTIVE_PER_OWNER) {
    return {
      ok: false,
      status: 429,
      error: `You already have ${MAX_ACTIVE_PER_OWNER} export${MAX_ACTIVE_PER_OWNER === 1 ? '' : 's'} running. Wait for one to finish, or cancel it.`,
    }
  }

  if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true })

  // 128 bits. The old id was a UUID cut to 8 hex characters, which is 32 bits:
  // small enough to enumerate, and the id was the only thing standing between a
  // stranger and someone else's finished render.
  const id = randomBytes(16).toString('hex')
  const safeName = (req.name ?? 'morph').replace(/[^a-z0-9-_]+/gi, '-').toLowerCase()
  const outFile = join(OUT_DIR, `${safeName}-${id}.${EXTENSION[req.container]}`)

  /*
   * Backstop, not the fix. The container is already checked against the four
   * known values in the guard, which is what closes the hole where a container
   * of "../../../../tmp/x" sent ffmpeg's output wherever that resolved. This
   * asserts the property that check exists to guarantee, so a future edit to
   * the naming cannot quietly reintroduce it.
   */
  if (resolve(outFile) !== outFile || !outFile.startsWith(OUT_DIR + sep)) {
    return { ok: false, status: 400, error: 'That export name could not be used. Try a simpler one.' }
  }

  const job: ExportJob = {
    id,
    owner,
    status: 'pending',
    progress: 0,
    startedAt: Date.now(),
    frames: 0,
    ...(notes.length ? { notes } : {}),
  }
  jobs.set(id, job)

  const controller = new AbortController()
  const entry: Running = { controller, timedOut: false, timer: null }
  entry.timer = setTimeout(() => {
    entry.timedOut = true
    controller.abort()
  }, TIMEOUT_MS)
  running.set(id, entry)

  void (async () => {
    const inputFps = req.fps * req.motionBlur
    const ffmpeg = spawn('ffmpeg', ffmpegArgs(req, inputFps, outFile), {
      stdio: ['pipe', 'ignore', 'pipe'],
    })

    let stderr = ''
    ffmpeg.stderr.on('data', (chunk) => {
      stderr += String(chunk)
      if (stderr.length > 8000) stderr = stderr.slice(-8000)
    })

    const finished = new Promise<number>((res, rej) => {
      ffmpeg.on('close', res)
      ffmpeg.on('error', rej)
    })

    // Backpressure matters: a 4K frame is several MB and the encoder is slower
    // than the capture loop, so an unawaited write would balloon memory.
    const write = (buf: Buffer) =>
      new Promise<void>((res, rej) => {
        if (ffmpeg.stdin.write(buf)) return res()
        ffmpeg.stdin.once('drain', res)
        ffmpeg.stdin.once('error', rej)
      })

    try {
      job.status = 'rendering'
      await renderFrames(req, job, write, controller.signal)

      job.status = 'encoding'
      ffmpeg.stdin.end()

      const code = await finished
      if (code !== 0) {
        // The full output goes to the server log. ffmpeg names the file it was
        // writing, which is an absolute path inside the deployment.
        console.error(`[export] ffmpeg exited ${code}: ${stderr.slice(-600)}`)
        throw new ExportFailure('The encoder rejected the frames, so no file was written.')
      }

      job.bytes = statSync(outFile).size
      job.file = await storeRender(job, outFile)
      job.progress = 1
      job.status = 'done'
    } catch (err) {
      /*
       * An abort is either the user's decision or the wall clock running out,
       * and both arrive here as whatever call was in flight when the browser
       * closed. The signal is the reliable signal, not the error's shape.
       */
      if (controller.signal.aborted) {
        job.status = entry.timedOut ? 'error' : 'cancelled'
        if (entry.timedOut) {
          job.error = 'That export ran past the time limit and was stopped.'
        }
      } else {
        job.status = 'error'
        job.error =
          err instanceof ExportFailure
            ? err.message
            : 'The render failed before it finished, so no file was written.'
        if (!(err instanceof ExportFailure)) console.error('[export]', err)
      }

      try {
        ffmpeg.stdin.destroy()
        ffmpeg.kill('SIGKILL')
      } catch {
        /* already gone */
      }

      // The partial file is unplayable and would otherwise sit in exports/
      // looking like a real render.
      try {
        if (existsSync(outFile)) unlinkSync(outFile)
      } catch {
        /* best effort */
      }
    } finally {
      if (entry.timer) clearTimeout(entry.timer)
      running.delete(id)
      job.finishedAt = Date.now()
    }
  })()

  return { ok: true, job }
}
