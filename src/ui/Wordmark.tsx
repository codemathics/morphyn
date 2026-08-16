import type { ReactNode } from 'react'
import type { Theme } from '../theme'
import { asset } from '../base'

/**
 * Both official lockups, stacked so the unused theme is hidden rather than
 * unloaded. Height is --brand-h; width follows the 1024 by 201 source.
 */
function WordmarkImgs() {
  return (
    <>
      <img
        className="brand__wordmark brand__wordmark--dark"
        src={asset('morphyn-wordmark-dark.png')}
        alt=""
        width={1024}
        height={201}
        draggable={false}
      />
      <img
        className="brand__wordmark brand__wordmark--light"
        src={asset('morphyn-wordmark-light.png')}
        alt=""
        width={1024}
        height={201}
        draggable={false}
      />
    </>
  )
}

export function Wordmark({
  href,
  label = 'morphyn',
}: {
  href?: string
  label?: string
}) {
  const inner: ReactNode = <WordmarkImgs />
  if (href) {
    return (
      <a className="brand__lockup" href={href} aria-label={label}>
        {inner}
      </a>
    )
  }
  return (
    <span className="brand__lockup" tabIndex={0} aria-label={label}>
      {inner}
    </span>
  )
}

export const SUN_ICON = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <circle cx="8" cy="8" r="3.1" />
    <path d="M8 1.4v1.5M8 13.1v1.5M14.6 8h-1.5M2.9 8H1.4M12.67 3.33l-1.06 1.06M4.39 11.61l-1.06 1.06M12.67 12.67l-1.06-1.06M4.39 4.39 3.33 3.33" />
  </svg>
)

export const MOON_ICON = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <path d="M13.4 9.6A5.8 5.8 0 0 1 6.4 2.6a5.9 5.9 0 1 0 7 7Z" strokeLinejoin="round" />
  </svg>
)

export function ThemeToggle({
  theme,
  onToggle,
}: {
  theme: Theme
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="iconbtn"
      onClick={onToggle}
      aria-label={theme === 'dark' ? 'switch to light theme' : 'switch to dark theme'}
      title={theme === 'dark' ? 'light theme' : 'dark theme'}
    >
      {theme === 'dark' ? SUN_ICON : MOON_ICON}
    </button>
  )
}
