/**
 * End-to-end export smoke test: demo scenes -> API -> Playwright -> ffmpeg.
 *
 * The contact sheet proves frames render; this proves they encode.
 *
 *   pnpm smoke [mp4|webm|prores|gif]
 */

import { demoScenes } from '../src/engine/demo'
import { PRESETS, buildTimeline } from '../src/engine/choreograph'
import { DEFAULT_FILM, filmSize } from '../src/render/Film'

const ORIGIN = process.env.MORPH_ORIGIN ?? 'http://localhost:5300'
const container = (process.argv[2] ?? 'mp4') as 'mp4' | 'webm' | 'prores' | 'gif'

async function main() {
  const { before, after } = demoScenes()
  const motion = PRESETS.soft.config
  const film = { ...DEFAULT_FILM, resolution: 1080 }
  const timeline = buildTimeline(before, after, motion)
  const size = filmSize(film)

  console.log(`exporting ${container} at ${size.width}x${size.height}, ${Math.round(timeline.duration)}ms`)

  const res = await fetch(`${ORIGIN}/api/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      payload: { before, after, motion, film },
      fps: 60,
      motionBlur: 1,
      width: size.width,
      height: size.height,
      durationMs: timeline.duration,
      container,
      origin: ORIGIN,
      name: 'smoke',
    }),
  })

  const started = await res.json()
  if (!res.ok) throw new Error(started.error ?? `export failed to start (${res.status})`)
  const id = started.job.id

  for (;;) {
    await new Promise((r) => setTimeout(r, 700))
    const poll = await fetch(`${ORIGIN}/api/export/${id}`)
    const { job } = await poll.json()
    process.stdout.write(`\r  ${job.status} ${Math.round(job.progress * 100)}%   `)
    if (job.status === 'done') {
      console.log(`\ndone: ${job.file}`)
      return
    }
    if (job.status === 'error') throw new Error(job.error)
  }
}

main().catch((err) => {
  console.error('\n', err.message ?? err)
  process.exit(1)
})
