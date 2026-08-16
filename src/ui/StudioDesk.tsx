/**
 * A live slice of the studio on the landing closer.
 *
 * Same fields, same motion panel, same engine. Brand chrome stays in the
 * landing nav so the desk is the working surface, not a second app header.
 * Hover a preset, switch the sample, drag morph duration: the film on the
 * stage is the one the export uses.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PRESETS, buildTimeline, type MotionConfig, type PresetName } from '../engine/choreograph'
import { sampleScenes, type DemoSample } from '../engine/demo'
import { makeLoop } from '../engine/timeline'
import { DEFAULT_FILM, Film, filmSize, type FilmConfig } from '../render/Film'
import type { Theme } from '../theme'
import { appPath } from '../base'
import { FrameField } from './FrameField'
import { PresetPreview } from './PresetPreview'
import { Section, Segmented, Slider } from './controls'
import { Wordmark } from './Wordmark'

const STUDIO = appPath('/studio')

const FILM_BG = {
  dark: '#0e0e0d',
  light: '#f2f0eb',
} as const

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

function formatTime(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function StudioDesk({
  theme,
  reducedMotion,
}: {
  theme: Theme
  reducedMotion: boolean
}) {
  const [sample, setSample] = useState<DemoSample>('logos')
  const [preset, setPreset] = useState<PresetName>('soft')
  const [hovered, setHovered] = useState<PresetName | null>(null)
  const [overrides, setOverrides] = useState<Partial<MotionConfig>>({})
  const [beforeUrl, setBeforeUrl] = useState('')
  const [afterUrl, setAfterUrl] = useState('')
  const [playing, setPlaying] = useState(!reducedMotion)
  const [time, setTime] = useState(0)

  const shown = hovered ?? preset
  const motion = useMemo(
    () => ({ ...PRESETS[preset].config, ...overrides }),
    [preset, overrides],
  )

  const scenes = useMemo(() => sampleScenes(sample), [sample])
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
  const stageRef = useRef<HTMLDivElement>(null)
  const [displayScale, setDisplayScale] = useState(0.3)

  useEffect(() => {
    if (reducedMotion) {
      setPlaying(false)
      setTime(loop.forward.duration)
      return
    }
    setPlaying(true)
    setTime(0)
  }, [reducedMotion, loop, sample, preset, overrides])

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
      const width = el.clientWidth - 56
      const height = el.clientHeight - 56
      if (width <= 0 || height <= 0) return
      setDisplayScale(Math.min(width / size.width, height / size.height))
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

  return (
    <div className="land-desk" aria-label="the morphyn studio">
      <div className="studio">
        <aside className="panel panel--left">
          <div className="brand">
            <h2 className="brand__id" aria-label="morphyn">
              <Wordmark href={STUDIO} />
            </h2>
          </div>
          <Section title="frames" collapsible={false} summary="not set">
            <p className="lede">link the same screen twice: before your change, and after it.</p>
            <FrameField
              id="land-before-url"
              label="before"
              placeholder="figma.com/design/…?node-id=1-234"
              value={beforeUrl}
              settled={false}
              invite
              onChange={setBeforeUrl}
            />
            <FrameField
              id="land-after-url"
              label="after"
              placeholder="figma.com/design/…?node-id=5-678"
              value={afterUrl}
              settled={false}
              onChange={setAfterUrl}
            />
            <a className="btn btn--primary btn--block" href={STUDIO}>
              generate
            </a>
            <p className="hint">open the studio to generate from your own frames.</p>
            <Segmented
              label="sample"
              value={sample}
              onChange={setSample}
              options={[
                { value: 'logos', label: 'logos', title: 'an icon morphing into another icon' },
                { value: 'billing', label: 'product', title: 'a ui redesign' },
              ]}
            />
          </Section>
        </aside>

        <main className="stagearea">
          <div className="stage-wrap" ref={stageRef}>
            <div
              className="stage-frame"
              style={{
                width: `${Math.round(size.width * displayScale)}px`,
                height: `${Math.round(size.height * displayScale)}px`,
              }}
            >
              <div
                className="land-desk__shot"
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
            </div>
          </div>
          <div className="transport">
            <div className="deck">
              <button
                type="button"
                className="deck__btn"
                onClick={toggle}
                aria-label={playing ? 'pause' : 'play'}
                title={playing ? 'pause' : 'play'}
              >
                {playing ? PAUSE_ICON : PLAY_ICON}
              </button>
              <span className="deck__rule" aria-hidden="true" />
              <span className="timecode">
                <b>{formatTime(time)}</b>
                <span>/ {formatTime(loop.duration)}</span>
              </span>
            </div>
          </div>
        </main>

        <aside className="panel panel--right">
          <div className="brand">
            <h2 className="brand__title">settings</h2>
          </div>
          <Section
            title="motion"
            collapsible={false}
            summary={`${PRESETS[preset].label.toLowerCase()} \u00b7 ${motion.morphDuration}ms`}
          >
            <PresetPreview
              preset={shown}
              playing={!reducedMotion && hovered !== null}
              reducedMotion={reducedMotion}
            />
            <Segmented
              label="motion preset"
              value={preset}
              onHover={(v) => setHovered(v)}
              onChange={(value) => {
                setPreset(value)
                setOverrides({})
              }}
              options={(Object.keys(PRESETS) as PresetName[]).map((key) => ({
                value: key,
                label: PRESETS[key].label.toLowerCase(),
              }))}
            />
            <div className="stack" style={{ marginTop: 'var(--space-sm)' }}>
              <Slider
                label="morph"
                unit="ms"
                min={200}
                max={1600}
                step={10}
                value={motion.morphDuration}
                onChange={(v) => setOverrides((o) => ({ ...o, morphDuration: v }))}
              />
              <Slider
                label="stagger"
                unit="ms"
                min={0}
                max={90}
                step={1}
                value={motion.stagger}
                onChange={(v) => setOverrides((o) => ({ ...o, stagger: v }))}
              />
            </div>
          </Section>
        </aside>
      </div>
    </div>
  )
}
