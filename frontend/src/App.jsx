import { Outlet, NavLink, useLocation } from 'react-router-dom'
import { useTheme } from './hooks/useTheme'
import { useScheduleOff } from './hooks/useScheduleOff'
import DevLocationPanel from './components/DevLocationPanel'
import InstallPrompt from './components/InstallPrompt'
import OfflineIndicator from './components/OfflineIndicator'
import './campus-ui.css'
import './polish.css'

function AppHeader({ theme, toggleTheme, showInstall, canInstall }) {
  const dark = theme === 'dark'
  const themeLabel = dark ? 'Switch to light theme' : 'Switch to dark theme'
  const scheduleOff = useScheduleOff()

  return (
    <header className="app-header">
      <NavLink to="/" end className="brand" aria-label="SSN Campus Navigator home">
        <img src="/ssn-logo.webp" alt="" className="brand-logo" />
        <span>Campus Navigator</span>
      </NavLink>
      <nav aria-label="Main navigation">
        <OfflineIndicator />
        {!scheduleOff && <NavLink to="/events" className="schedule-link" aria-label="Fest Schedule">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M3 10h18M8 3v4m8-4v4m-8 7h2m4 0h2m-8 4h2" />
          </svg>
          <span>Schedule</span>
        </NavLink>}
        {canInstall && (
          <button type="button" className="header-install" aria-label="Install app" title="Install app" onClick={showInstall}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3v11m-4-4 4 4 4-4M5 16v4h14v-4" />
            </svg>
          </button>
        )}
        <button type="button" className="theme-toggle" aria-label={themeLabel} title={themeLabel} onClick={toggleTheme}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {dark ? (
              <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>
            ) : (
              <path d="M20.6 15.5A9 9 0 0 1 8.5 3.4 9 9 0 1 0 20.6 15.5Z" />
            )}
          </svg>
        </button>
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
