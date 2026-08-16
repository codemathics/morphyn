/**
 * Shared theme. The landing and the studio are one product, so the choice
 * has to survive the hop between them.
 *
 * Applied the same way the studio always did: suppress transitions for one
 * frame, commit the colours, then re-enable. Deferred removal used to leave
 * `transition: none` stuck on the root in a background tab.
 */

import { useEffect, useState } from 'react'

export type Theme = 'dark' | 'light'

const THEME_KEY = 'morph.theme'

export function readTheme(): Theme {
  try {
    const value = localStorage.getItem(THEME_KEY)
    if (value === 'light' || value === 'dark') return value
  } catch {
    /* private mode still gets the default */
  }
  return 'dark'
}

export function writeTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    /* remembering the choice is optional */
  }
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement
  root.classList.add('theme-switching')
  root.dataset.theme = theme
  void root.offsetHeight
  root.classList.remove('theme-switching')
}

export function useTheme(): [Theme, (next: Theme | ((prev: Theme) => Theme)) => void] {
  const [theme, setTheme] = useState<Theme>(readTheme)

  useEffect(() => {
    applyTheme(theme)
    writeTheme(theme)
  }, [theme])

  return [theme, setTheme]
}

export function useReducedMotion(): boolean {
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
