/**
 * The public face of morphyn.
 *
 * One job: make the product understood, then send people into the studio.
 * The explanation is a live clip from the same engine the export uses, not a
 * screenshot or a CSS dissolve. Hierarchy comes from type and space, the same
 * way the studio does it.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PRESETS, buildTimeline, type MotionConfig } from './engine/choreograph'
import { framesScenes, sampleScenes, skeletonScenes, type DemoSample } from './engine/demo'
import { EASING } from './engine/easing'
import { makeLoop, sampleLoop } from './engine/timeline'
import { DEFAULT_FILM, Film, filmSize, type FilmConfig } from './render/Film'
import { useReducedMotion, useTheme, type Theme } from './theme'
import { Segmented } from './ui/controls'
import { BuyCoffee } from './ui/BuyCoffee'
import { PresetPreview } from './ui/PresetPreview'
import { StudioDesk } from './ui/StudioDesk'
import { ThemeToggle, Wordmark } from './ui/Wordmark'
import { appPath, asset } from './base'

const STUDIO = appPath('/studio')

const STEPS = [
  {
    n: '01',
    title: 'paste two frames',
    body: 'a before and an after. in figma, right-click a frame and choose copy link to selection.',
  },
  {
    n: '02',
    title: 'it reads the real layers',
    body: 'geometry, paints, gradients, vector paths, type. nothing is screenshotted.',
  },
  {
    n: '03',
    title: 'it works out what became what',
    body: 'seven signals, not just the layer name. rename a button and it still finds it.',
  },
  {
    n: '04',
    title: 'it choreographs the move',
    body: 'exits clear, surviving structure travels, new material lands. overlapping, not sequential.',
  },
  {
    n: '05',
    title: 'you export the film',
    body: 'mp4, webm, prores, or gif. hd, 2k, or 4k. 30 or 60fps, with real accumulation blur if you want it.',
  },
] as const

/**
 * Film backdrop hexes, kept in lockstep with --bg. The Film API takes a
 * colour string it can burn into an export, so it cannot read a CSS variable.
 */
const FILM_BG = {
  dark: '#0e0e0d',
  light: '#f2f0eb',
} as const

function HeroFilm({
  sample,
  theme,
  reducedMotion,
}: {
  sample: DemoSample
  theme: 'dark' | 'light'
  reducedMotion: boolean
}) {
  const scenes = useMemo(() => sampleScenes(sample), [sample])
  const motion = useMemo(
    () => ({
      ...PRESETS.soft.config,
      holdBefore: 420,
      holdAfter: 640,
    }),
    [],
  )
  const loop = useMemo(() => {
    const forward = buildTimeline(scenes.before, scenes.after, motion)
    const back = buildTimeline(scenes.after, scenes.before, motion)
    return makeLoop(forward, back)
  }, [scenes, motion])

  const film = useMemo<FilmConfig>(
    () => ({
      ...DEFAULT_FILM,
      format: sample === 'logos' ? '1:1' : '16:9',
      background: FILM_BG[theme],
      shadow: sample === 'billing',
      shadowAmount: 0.4,
      padding: sample === 'logos' ? 0.16 : 0.12,
      cardRadius: sample === 'logos' ? 28 : 16,
      showLabels: false,
      showProgress: true,
    }),
    [sample, theme],
  )

  const size = useMemo(() => filmSize(film), [film])
  const stageRef = useRef<HTMLButtonElement>(null)
  const [displayScale, setDisplayScale] = useState(0.4)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(!reducedMotion)

  useEffect(() => {
    if (reducedMotion) {
      setPlaying(false)
      setTime(loop.forward.duration)
      return
    }
    setPlaying(true)
    setTime(0)
  }, [reducedMotion, loop, sample])

  const rafRef = useRef(0)
  const lastRef = useRef(0)

  useEffect(() => {
    if (!playing) return
    lastRef.current = performance.now()
    const tick = (now: number) => {
      const delta = now - lastRef.current
      lastRef.current = now
      setTime((prev) => {
        const next = prev + delta
        return next >= loop.duration ? 0 : next
      })
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [playing, loop.duration])

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => {
      const width = el.clientWidth
      if (!width) return
      setDisplayScale(width / size.width)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [size])

  const toggle = useCallback(() => {
    if (reducedMotion) return
    setPlaying((p) => !p)
  }, [reducedMotion])

  const frame = useMemo(() => sampleLoop(loop, time), [loop, time])
  const before = sample === 'logos' ? 'icon 1' : 'before'
  const after = sample === 'logos' ? 'icon 2' : 'after'
  const leaving = frame.reversed ? after : before
  const arriving = frame.reversed ? before : after
  const swap = EASING.inOut(Math.min(1, Math.max(0, (frame.progress - 0.3) / 0.4)))

  return (
    <button
      type="button"
      className="land-film"
      ref={stageRef}
      onClick={toggle}
      aria-label={
        reducedMotion
          ? 'demo morph, paused'
          : playing
            ? 'pause the demo morph'
            : 'play the demo morph'
      }
      style={{ height: `${Math.round(size.height * displayScale)}px` }}
    >
      <div
        className="land-film__shot"
        style={{
          width: `${size.width}px`,
          height: `${size.height}px`,
          transform: `scale(${displayScale})`,
        }}
      >
        <Film
          loop={loop}
          time={time}
          config={film}
          displayScale={1}
          disableCamera={reducedMotion}
        />
      </div>
      <span className="land-film__caption" aria-hidden="true">
        <span
          style={{
            opacity: 1 - swap,
            transform: `translateY(calc(var(--space-2xs) * ${(-swap).toFixed(3)}))`,
          }}
        >
          {leaving}
        </span>
        <span
          style={{
            opacity: swap,
            transform: `translateY(calc(var(--space-2xs) * ${(1 - swap).toFixed(3)}))`,
          }}
        >
          {arriving}
        </span>
      </span>
    </button>
  )
}

/**
 * The empty-state paste sequence, at the same tempos the studio uses: short
 * holds, a real press, a spring on the release.
 */
function pasteMotion(step: number): MotionConfig {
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
  return step === 3 ? press : step === 4 ? release : flow
}

function HowPlay({
  theme,
  reducedMotion,
}: {
  theme: Theme
  reducedMotion: boolean
}) {
  const [active, setActive] = useState(0)
  const [hovered, setHovered] = useState<number | null>(null)
  const shown = hovered ?? active

  const pasteScenes = useMemo(() => framesScenes(theme), [theme])
  const skeleton = useMemo(() => {
    const pair = skeletonScenes()
    return [pair.before, pair.after]
  }, [])
  const billing = useMemo(() => {
    const pair = sampleScenes('billing')
    return [pair.before, pair.after]
  }, [])
  const logos = useMemo(() => {
    const pair = sampleScenes('logos')
    return [pair.before, pair.after]
  }, [])

  const demo = useMemo(() => {
    if (shown === 0) return { scenes: pasteScenes, config: pasteMotion, radius: 12 }
    if (shown === 1) return { scenes: skeleton, config: PRESETS.soft.config, radius: 12 }
    if (shown === 2) return { scenes: billing, config: PRESETS.soft.config, radius: 16 }
    if (shown === 3) return { scenes: logos, config: PRESETS.soft.config, radius: 20 }
    return { scenes: billing, config: PRESETS.cinematic.config, radius: 16 }
  }, [shown, pasteScenes, skeleton, billing, logos])

  return (
    <div className="land-how__play">
      <div className="land-how__demo" aria-hidden="true">
        <PresetPreview
          preset="soft"
          playing={!reducedMotion}
          reducedMotion={reducedMotion}
          cardRadius={demo.radius}
          scenes={demo.scenes}
          config={demo.config}
          loop
        />
        <p className="eyebrow">{STEPS[shown].title}</p>
      </div>
      <ol
        className="land-steps"
        onPointerLeave={() => setHovered(null)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          const next = e.key === 'ArrowDown' ? active + 1 : active - 1
          setActive(Math.max(0, Math.min(STEPS.length - 1, next)))
        }}
      >
        {STEPS.map((step, index) => (
          <li key={step.n}>
            <button
              type="button"
              className="land-step"
              aria-current={index === shown ? 'step' : undefined}
              aria-pressed={index === active}
              onClick={() => setActive(index)}
              onPointerEnter={() => setHovered(index)}
              onFocus={() => setHovered(index)}
            >
              <span className="land-step__n num" aria-hidden="true">
                {step.n}
              </span>
              <span className="land-step__copy">
                <span className="land-step__title">{step.title}</span>
                <span className="land-step__body">{step.body}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}

export function Landing() {
  const [theme, setTheme] = useTheme()
  const reducedMotion = useReducedMotion()
  const [sample, setSample] = useState<DemoSample>('logos')

  useEffect(() => {
    document.title = 'morphyn'
  }, [])

  return (
    <div className="land">
      <header className="land-nav">
        <div className="land-nav__inner">
          <h1 className="land-nav__brand">
            <Wordmark href={appPath('/')} />
          </h1>
          <div className="land-nav__actions">
            <ThemeToggle theme={theme} onToggle={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))} />
            <a className="btn btn--primary" href={STUDIO}>
              open morphyn
            </a>
            <BuyCoffee variant="corner" />
          </div>
        </div>
      </header>

      <main>
        <section className="land-hero" aria-labelledby="land-hero-title">
          <p className="eyebrow">figma, in motion</p>
          <h2 id="land-hero-title" className="land-hero__title">
            animate what changed between two frames.
          </h2>
          <p className="land-hero__lede">
            paste a before and an after from figma. morphyn reads the real layer tree and turns
            the difference into a clip you can export at 4k.
          </p>
          <div className="land-hero__cta">
            <a className="btn btn--primary" href={STUDIO}>
              open morphyn
            </a>
            <a className="btn" href="#how">
              how it works
            </a>
          </div>

          <div className="land-hero__stage" data-wide={sample === 'billing' ? 'true' : 'false'}>
            <HeroFilm sample={sample} theme={theme} reducedMotion={reducedMotion} />
            <div className="land-hero__switch">
              <Segmented
                label="demo sample"
                value={sample}
                onChange={setSample}
                options={[
                  { value: 'logos', label: 'logos', title: 'an icon morphing into another icon' },
                  { value: 'billing', label: 'product', title: 'a ui redesign' },
                ]}
              />
            </div>
          </div>
        </section>

        <section className="land-how" id="how" aria-labelledby="land-how-title">
          <h2 id="land-how-title" className="land-how__title">
            how it works
          </h2>
          <HowPlay theme={theme} reducedMotion={reducedMotion} />
        </section>

        <section className="land-close" aria-labelledby="land-close-title">
          <h2 id="land-close-title" className="land-close__title">
            the studio is ready.
          </h2>
          <p className="land-close__lede">
            paste two frame links, or watch a built-in sample first. no screenshot, no dissolve.
          </p>
          <StudioDesk theme={theme} reducedMotion={reducedMotion} />
        </section>
      </main>

      <footer className="land-foot">
        <div className="land-foot__brand">
          <Wordmark href={appPath('/')} />
          <a
            className="land-by"
            href="https://github.com/codemathics"
            target="_blank"
            rel="noreferrer"
            aria-label="built by codemathics"
          >
            <span className="land-by__copy">
              <span className="land-by__lead">
                <span className="land-by__mark">built by</span>
                <span className="land-by__face" aria-hidden="true">
                  <img src={asset('codemathics.png')} alt="" width={22} height={22} />
                </span>
              </span>
              <span className="land-by__name">codemathics</span>
            </span>
          </a>
        </div>
        <div className="land-foot__meta">
          <BuyCoffee variant="button" />
          <p>before, after, film.</p>
        </div>
      </footer>
    </div>
  )
}
