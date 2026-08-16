/**
 * Frame-by-frame QA.
 *
 * Watching a 2-second transition at speed hides everything that's wrong with
 * it. This drives the real render page through the real export path, captures
 * a strip of frames across the transition, and montages them so the easing,
 * the stagger and the crossfade midpoints can be inspected as stills.
 *
 *   pnpm qa                      # demo scenes
 *   pnpm qa <beforeUrl> <after>  # real Figma frames
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { demoScenes } from '../src/engine/demo'
import { PRESETS, buildTimeline } from '../src/engine/choreograph'
import { summarizeMatch } from '../src/engine/match'
import { DEFAULT_FILM, filmSize } from '../src/render/Film'
import { fetchImageFills, fetchNodeTree, parseFigmaUrl } from '../server/figma'
import { normalizeScene } from '../server/normalize'
import type { Scene } from '../src/engine/types'

const ORIGIN = process.env.MORPH_ORIGIN ?? 'http://localhost:5300'
const OUT = resolve(process.cwd(), 'qa')
const COLUMNS = 6
const ROWS = 4

async function sceneFromUrl(url: string): Promise<Scene> {
  const target = parseFigmaUrl(url)
  const [{ document }, images] = await Promise.all([
    fetchNodeTree(target),
    fetchImageFills(target.fileKey),
  ])
  return normalizeScene(document, {
    sceneId: `${target.fileKey}:${target.nodeId}`,
    images,
  })
}

async function main() {
  const [beforeUrl, afterUrl] = process.argv.slice(2)

  const scenes =
    beforeUrl && afterUrl
      ? {
          before: await sceneFromUrl(beforeUrl),
          after: await sceneFromUrl(afterUrl),
        }
      : demoScenes()

  const motion = PRESETS.soft.config
  const film = { ...DEFAULT_FILM, resolution: 720 }
  const timeline = buildTimeline(scenes.before, scenes.after, motion)
  const size = filmSize(film)

  console.log(`before: ${scenes.before.name} — ${scenes.before.elements.length} layers`)
  console.log(`after:  ${scenes.after.name} — ${scenes.after.elements.length} layers`)
  console.log('match:', summarizeMatch(timeline.match))
  console.log(
    'tracks:',
    timeline.tracks
      .slice()
      .sort((a, b) => a.start - b.start)
      .map((t) => `${t.role[0]} ${t.from?.name ?? t.to?.name} @${Math.round(t.start)}`)
      .join('\n        '),
  )
  for (const w of [...scenes.before.warnings, ...scenes.after.warnings]) console.log('  !', w)

  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })

  const browser = await chromium.launch({
    args: ['--force-color-profile=srgb', '--font-render-hinting=none', '--hide-scrollbars'],
  })
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => console.error('  page error:', e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('  console:', m.text())
  })

  await page.goto(`${ORIGIN}/render`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => typeof (window as any).__morphInit === 'function', {
    timeout: 15000,
  })

  const init = await page.evaluate(
    async (payload) => await (window as any).__morphInit(payload),
    { before: scenes.before, after: scenes.after, motion, film } as any,
  )
  if ((init as any)?.error) throw new Error((init as any).error)
  await page.waitForFunction(() => (window as any).__morphReady === true, { timeout: 30000 })

  // Sample the window where something is actually moving. The holds are static
  // by definition, and spending tiles on them buys no information — the first
  // pass wasted ten of twenty-four frames on two identical still images.
  const starts = timeline.tracks.map((t) => t.start)
  const ends = timeline.tracks.map((t) => t.start + t.duration)
  const motionStart = starts.length ? Math.min(...starts) : timeline.transitionStart
  const motionEnd = ends.length ? Math.max(...ends) : timeline.transitionEnd

  const total = COLUMNS * ROWS
  const lead = 60
  const times: number[] = []
  for (let i = 0; i < total; i++) {
    const f = i / (total - 1)
    times.push(motionStart - lead + f * (motionEnd - motionStart + lead * 2))
  }

  const files: string[] = []
  for (let i = 0; i < times.length; i++) {
    const t = Math.max(0, Math.min(timeline.duration, times[i]))
    await page.evaluate((time) => (window as any).__morphSeek(time), t)
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )
    const file = join(OUT, `f${String(i).padStart(2, '0')}.png`)
    await page.screenshot({ path: file, animations: 'disabled' })
    files.push(file)
    process.stdout.write(`\r  captured ${i + 1}/${times.length}`)
  }
  process.stdout.write('\n')

  await browser.close()

  // Label each tile with its timestamp so a defect can be traced to a time.
  writeFileSync(
    join(OUT, 'times.txt'),
    times.map((t, i) => `f${String(i).padStart(2, '0')}  ${Math.round(t)}ms`).join('\n'),
  )

  const sheet = join(OUT, 'contact-sheet.png')
  const montage = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-i', join(OUT, 'f%02d.png'),
      '-filter_complex', `scale=iw/2:ih/2,tile=${COLUMNS}x${ROWS}:margin=8:padding=6:color=#101114`,
      '-frames:v', '1',
      sheet,
    ],
    { encoding: 'utf8' },
  )
  if (montage.status !== 0) {
    console.error(montage.stderr?.slice(-800))
    throw new Error('montage failed')
  }

  console.log(`\ncontact sheet: ${sheet}`)
  console.log(`timings:       ${join(OUT, 'times.txt')}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
