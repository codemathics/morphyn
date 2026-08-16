/**
 * A live preview of what a motion preset actually does.
 *
 * The preset names are honest but not informative: nobody can tell from the
 * word "Cinematic" whether it will suit their clip. This runs the real
 * choreographer over an abstract skeleton, so what you see here is the same
 * code path that will render the export, only smaller and wordless.
 *
 * Hovering a preset previews it without committing. Leaving lets the pass
 * finish rather than cutting mid-motion, because stopping a demonstration
 * halfway is worse than not starting it.
 */

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PRESETS, buildTimeline, type MotionConfig, type PresetName } from '../engine/choreograph'
import { skeletonScenes } from '../engine/demo'
import type { Scene } from '../engine/types'
import { sampleTimeline } from '../engine/timeline'
import { Stage } from '../render/Stage'

/** Pause at the end so the after state is readable before it loops. */
const LOOP_TAIL_MS = 420

export const PresetPreview = memo(function PresetPreview({
  preset,
  playing,
  reducedMotion,
  cardRadius = 0,
  scenes: providedScenes,
  config: configOverride,
  loop = false,
}: {
  /** The preset to demonstrate: hovered if any, otherwise selected. */
  preset: PresetName
  /** True while a preset button is hovered or focused. */
  playing: boolean
  reducedMotion: boolean
  /** Match the container's inner radius so the artboard's own corners align. */
  cardRadius?: number
  /**
   * Override the skeleton. Two scenes tween once; three or more run as a loop,
   * each step morphing into the next and the last returning to the first.
   */
  scenes?: Scene[]
  /**
   * Motion override. The preset preview must follow the selected preset - that
   * is its whole job - but an illustration should not change character every
   * time the user tries a different preset in the panel beside it.
   */
  config?: MotionConfig | ((step: number) => MotionConfig)
  /**
   * Keep a two-scene pair moving. Without this, a pair plays once and sits on
   * the after. Three or more scenes already wrap; this adds the return morph
   * so a pair does the same.
   */
  loop?: boolean
}) {
  const fallback = useMemo(() => {
    const pair = skeletonScenes()
    return [pair.before, pair.after]
  }, [])
  const scenes = providedScenes ?? fallback

  /**
   * One timeline per step. A cycle of three or more wraps back to the start, so
   * the loop closes on a real morph instead of a cut. A pair does the same when
   * `loop` is on, adding the return morph so it does not snap back.
   */
  const steps = useMemo(() => {
    const cyclic = scenes.length > 2 || (loop && scenes.length === 2)
    const count = cyclic ? scenes.length : scenes.length - 1
    // Per-step config, because a sequence rarely wants one tempo throughout: a
    // press has to run at press speed while the beats around it breathe.
    const configFor = (step: number): MotionConfig =>
      typeof configOverride === 'function'
        ? configOverride(step)
        : (configOverride ?? PRESETS[preset].config)
    return Array.from({ length: Math.max(1, count) }, (_, i) =>
      buildTimeline(scenes[i], scenes[(i + 1) % scenes.length], configFor(i)),
    )
  }, [scenes, preset, configOverride, loop])

  const totalDuration = useMemo(
    () => steps.reduce((sum, t) => sum + t.duration, 0),
    [steps],
  )

  const [time, setTime] = useState(0)
  const rafRef = useRef(0)
  const lastRef = useRef(0)
  // Set when the pointer leaves mid-pass: keep going, then settle.
  const finishingRef = useRef(false)
  /**
   * The clock, mirrored outside React state.
   *
   * The loop has to decide whether to schedule another frame *before* handing
   * the new value to React. Reading `time` inside a state updater cannot do
   * that: the updater's return value is not visible to the code that must
   * choose to stop, so the loop kept running, walked past its settle point, and
   * with the finishing flag already spent, wrapped back to zero and looped
   * forever instead of resting.
   */
  const timeRef = useRef(0)

  useEffect(() => {
    // Changing preset re-arms the demonstration rather than replaying it
    // unprompted; the play effect decides whether it runs.
    finishingRef.current = false
  }, [preset])

  useEffect(() => {
    if (reducedMotion) {
      // Show the destination rather than an animation the user opted out of.
      timeRef.current = totalDuration
      setTime(totalDuration)
      return
    }

    if (!playing) {
      // Mid-pass, let it run out; a demonstration cut off halfway is worse than
      // one that never started. Otherwise settle on the after state, which is
      // both the meaningful result and the quieter thing to leave on screen.
      if (timeRef.current > 0 && timeRef.current < totalDuration) {
        finishingRef.current = true
      } else {
        timeRef.current = totalDuration
        setTime(totalDuration)
        return
      }
    } else {
      finishingRef.current = false
      // Always replay from the top: comparing two presets only works if both
      // start from the same frame.
      timeRef.current = 0
      setTime(0)
    }

    lastRef.current = performance.now()

    const tick = (now: number) => {
      const delta = now - lastRef.current
      lastRef.current = now

      let next = timeRef.current + delta

      if (next >= totalDuration + LOOP_TAIL_MS) {
        if (!loop && finishingRef.current) {
          // The pass has run out. Settle on the final frame and stop asking for
          // frames entirely; anything else resumes the loop a tick later.
          finishingRef.current = false
          timeRef.current = totalDuration
          setTime(totalDuration)
          return
        }
        next = 0
      }

      timeRef.current = next
      setTime(next)
      rafRef.current = requestAnimationFrame(tick)
    }

    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
    // `time` is intentionally not a dependency: reading it would restart the
    // loop every frame. It is only sampled when the play state flips.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, steps, totalDuration, reducedMotion, loop])

  /** Walk the chain to find which step the clock is currently inside. */
  const frame = useMemo(() => {
    let remaining = Math.min(time, totalDuration)
    for (const step of steps) {
      if (remaining <= step.duration) return sampleTimeline(step, remaining)
      remaining -= step.duration
    }
    const last = steps[steps.length - 1]
    return sampleTimeline(last, last.duration)
  }, [steps, time, totalDuration])

  // The skeleton is authored at a fixed size but the panel is resizable, so a
  // fixed scale would crop the composition off-centre as the panel narrows.
  const boxRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(1)

  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const measure = () => {
      const available = el.clientWidth
      if (!available) return
      // Fill the width in both directions. The skeleton is made of plain DOM
      // rectangles, not bitmaps, so scaling past 1 stays perfectly crisp — and
      // capping it at 1 was what left bars of empty panel either side of the
      // artboard whenever the pane was wider than the authored canvas.
      setFit(available / scenes[0].width)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [scenes])

  return (
    <div
      className="preview"
      ref={boxRef}
      // Exposed so play state can be verified directly rather than inferred
      // from whether pixels happen to be moving, which reads a hold phase as
      // "stopped" and a loop tail as "still running".
      data-playing={playing ? 'true' : 'false'}
      aria-hidden="true"
      style={{ height: `${Math.round(scenes[0].height * fit)}px` }}
    >
      {/*
        The camera is off here regardless of motion preference. At thumbnail
        size a 1.4% push is invisible as a camera move, but it scales the
        artboard past the container it exactly fills — so the only thing it
        actually produced was square corners bleeding into the container's
        rounded clip for the length of the transition.
      */}
      <Stage frame={frame} fit={fit} cardRadius={cardRadius} disableCamera />
    </div>
  )
})
