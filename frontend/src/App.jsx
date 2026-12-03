import { useEffect, useRef } from 'react'
import { Outlet, NavLink, useLocation } from 'react-router-dom'
import { useTheme } from './hooks/useTheme'
import DevLocationPanel from './components/DevLocationPanel'
import InstallPrompt from './components/InstallPrompt'
import OfflineIndicator from './components/OfflineIndicator'
import './campus-ui.css'

function AppHeader({ theme, toggleTheme, showInstall, canInstall }) {
  const { pathname } = useLocation()
  const options = useRef(null)

  useEffect(() => {
    if (options.current) options.current.open = false
  }, [pathname])

  useEffect(() => {
    function closeOutside(event) {
      const menu = options.current
      if (menu?.open && !menu.contains(event.target)) menu.open = false
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [])

  function closeOptions() {
    const menu = options.current
    menu.open = false
    menu.querySelector('summary').focus()
  }

  return (
    <header className="app-header">
      <NavLink to="/" end className="brand" aria-label="SSN Campus Navigator home">
        <img src="/ssn-logo.webp" alt="" className="brand-logo" />
        <span>Campus Navigator</span>
      </NavLink>
      <nav aria-label="Main navigation">
        <OfflineIndicator />
        <NavLink to="/events" className="schedule-link" aria-label="Fest Schedule">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M3 10h18M8 3v4m8-4v4m-8 7h2m4 0h2m-8 4h2" />
          </svg>
          <span>Schedule</span>
        </NavLink>
        <details ref={options} className="app-options" onKeyDown={event => {
          if (event.key === 'Escape' && options.current?.open) closeOptions()
        }}>
          <summary aria-label="App options">
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" />
            </svg>
          </summary>
          <div className="app-options-popover">
            <button type="button" onClick={() => { toggleTheme(); closeOptions() }}>
              Switch to {theme === 'dark' ? 'light' : 'dark'} theme
            </button>
            {canInstall && <button type="button" onClick={() => { closeOptions(); showInstall() }}>Install app</button>}
          </div>
        </details>
      </nav>
    </header>
  )
}

export default function App() {
  const [theme, toggleTheme] = useTheme()
  const { pathname } = useLocation()
  return (
    <div className="app-shell visitor-shell">
      <InstallPrompt>
        {install => <AppHeader theme={theme} toggleTheme={toggleTheme} {...install} />}
      </InstallPrompt>
      <main className="app-main"><Outlet /></main>
      {pathname !== '/help' && <DevLocationPanel />}
    </div>
  )
}
