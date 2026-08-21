/**
 * Host surface the marketing page imports when it is bundled inside this app.
 *
 * The page is the vendored copy in `site/` (source of truth: morphyn-site).
 * It cannot ship a second copy of the engine, so this module is the only way
 * it reaches film, motion, and chrome. Keep the export list to what the page
 * actually uses; widening it is a contract change.
 */

export { PRESETS, buildTimeline, type MotionConfig, type PresetName } from './engine/choreograph'
export { framesScenes, sampleScenes, skeletonScenes, type DemoSample } from './engine/demo'
export { EASING } from './engine/easing'
export { makeLoop, sampleLoop } from './engine/timeline'
export { DEFAULT_FILM, Film, filmSize, type FilmConfig } from './render/Film'
export { useReducedMotion, useTheme, type Theme } from './theme'
export { Segmented, Section, Slider } from './ui/controls'
export { BuyCoffee } from './ui/BuyCoffee'
export { PresetPreview } from './ui/PresetPreview'
export { ThemeToggle, Wordmark } from './ui/Wordmark'
export { FrameField } from './ui/FrameField'
export { appPath, asset } from './base'
