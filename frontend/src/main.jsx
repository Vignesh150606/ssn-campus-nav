import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import './index.css'
import App from './App.jsx'
import Home from './pages/Home.jsx'
import { CampusHelp, EventPage, EventsList } from './lazy/routes.jsx'
import { registerSW } from 'virtual:pwa-register'
import { watchCampusWorker } from './pwa/updateGuards.js'
import LocationDeepLink from './pages/LocationDeepLink.jsx'
import BootGate from './components/BootGate.jsx'
import ScheduleOnly from './components/ScheduleOnly.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import { LocationProvider } from './context/LocationProvider.jsx'
import { flushQueuedOffline } from './analytics/analyticsClient.js'

// Resends any analytics events that were queued to IndexedDB while offline
// (see analytics/analyticsClient.js) the moment connectivity returns.
window.addEventListener('online', () => { flushQueuedOffline() })

// Only the visitor entry installs the navigation PWA.
if ('serviceWorker' in navigator) registerSW({
  immediate: true,
  onRegisteredSW: (_url, registration) => { if (registration) watchCampusWorker(registration) },
  // Activation and reload are owned by the navigation-aware update guard.
  onNeedReload: () => {},
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <LocationProvider>
        <BootGate>
          <BrowserRouter>
            <Routes>
              <Route path="/" element={<App />}>
                <Route index element={<Home />} />
                <Route path="event/:eventId" element={<ScheduleOnly><EventPage /></ScheduleOnly>} />
                <Route path="location/:locationId" element={<LocationDeepLink />} />
                <Route path="events" element={<ScheduleOnly><EventsList /></ScheduleOnly>} />
                <Route path="help" element={<CampusHelp />} />
              </Route>
            </Routes>
          </BrowserRouter>
        </BootGate>
      </LocationProvider>
    </ErrorBoundary>
  </StrictMode>,
)
