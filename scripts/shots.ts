/**
 * Studio screenshots, dark and light, at 2x.
 *
 *   pnpm shots
 */

import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'

const ORIGIN = process.env.MORPH_ORIGIN ?? 'http://localhost:5300'
const OUT = resolve(process.cwd(), 'qa')

async function main() {
  mkdirSync(OUT, { recursive: true })

  const browser = await chromium.launch()
  const context = await browser.newContext({
    viewport: { width: 1512, height: 900 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()

  await page.goto(ORIGIN, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Or watch the demo' }).click()
  // Park on a mid-transition frame so the shot shows the tool doing its job
  // rather than a static before state.
  await page.waitForSelector('.stage-frame')
  await page.keyboard.press('Space')
  await page.evaluate(() => {
    const scrub = document.querySelector('.scrub') as HTMLElement
    const r = scrub.getBoundingClientRect()
    scrub.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: r.left + r.width * 0.42,
        clientY: r.top + r.height / 2,
        bubbles: true,
        pointerId: 1,
      }),
    )
  })
  await page.waitForTimeout(200)

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t
    }, theme)
    await page.waitForTimeout(400)
    const file = join(OUT, `studio-${theme}.png`)
    await page.screenshot({ path: file })
    console.log(file)
  }

  await browser.close()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
