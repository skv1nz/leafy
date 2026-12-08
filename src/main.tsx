import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/fraunces'
import '@fontsource-variable/instrument-sans'
import './styles.css'
import './account.css'
import './download.css'
import { App } from './App'
import { StoreProvider } from './state/store'
import { migrateLegacyStorage } from './lib/rebrand'

// Runs before the first render: the store reads its key during this pass.
migrateLegacyStorage()

// Phone browsers report window.innerHeight without the bottom toolbar, but 100dvh still measures
// the taller layout viewport on some Chrome builds: the rail then slid under the toolbar. Measure
// the visible height ourselves and let the grid use it.
const fitViewport = () => {
 const height = Math.round(window.visualViewport?.height || window.innerHeight || 0)
 if (height > 0) document.documentElement.style.setProperty('--app-h', `${height}px`)
}
fitViewport()
window.addEventListener('resize', fitViewport)
window.visualViewport?.addEventListener('resize', fitViewport)

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <StoreProvider>
      <App />
    </StoreProvider>
  </StrictMode>,
)

requestAnimationFrame(() => {
  document.body.classList.add('is-booted')
  window.setTimeout(() => document.getElementById('boot')?.remove(), 700)
})
