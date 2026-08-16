import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Landing } from './Landing'
import { RenderHost } from './RenderHost'
import { applyTheme, readTheme } from './theme'
import { routeOf } from './base'
import './styles.css'
import './landing.css'

// Commit the stored theme before the first paint so a light choice does not
// flash the default dark canvas on the way in.
applyTheme(readTheme())

const root = createRoot(document.getElementById('root')!)
const route = routeOf(window.location.pathname)

function withChrome(node: ReactNode) {
  return <StrictMode>{node}</StrictMode>
}

// The export target renders bare, with none of the studio chrome and no
// StrictMode double-invocation to perturb the frame the exporter captures.
if (route === 'render') {
  document.body.classList.add('render-host')
  root.render(<RenderHost />)
} else if (route === 'studio') {
  root.render(withChrome(<App />))
} else {
  root.render(withChrome(<Landing />))
}
