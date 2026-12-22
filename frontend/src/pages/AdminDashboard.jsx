import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { API_BASE } from '../apiBase'
import EventForm from '../admin/EventForm'
import ReleaseRoute from '../admin/ReleaseRoute'
import { useAsk, useToast } from '../admin/feedback'
import { Board, EventRow } from '../admin/ui'
import { adminFetch, byStart, decodeJwtPayload, eventPayload, TOKEN_STORAGE_KEY } from './admin/adminShared'

// Each section loads when it is opened, and none of it is in the visitor precache.
const AdminAnalytics = lazy(() => import('./admin/AdminAnalytics'))
const ManageFestAdmins = lazy(() => import('./admin/ManageFestAdmins'))
const AccountSettings = lazy(() => import('./admin/AccountSettings'))
const AppSettings = lazy(() => import('./admin/AppSettings'))
const DevTools = lazy(() => import('./admin/DevTools'))
const FestAdminDashboard = lazy(() => import('./FestAdminDashboard'))

const SECTIONS = [
  ['Fest day', [['events', 'Events'], ['roads', 'Road Closures'], ['add', 'Add Event']]],
  ['Setup', [
    ['festadmins', 'Fest Admins'], ['app', 'App Settings'], ['account', 'Account Settings'], ['devtools', 'Map Tools'],
    // Visitor analytics is off by default, and then this section could only show zeros.
    ...(import.meta.env.VITE_ANALYTICS_ENABLED === 'true' ? [['analytics', 'Analytics']] : []),
  ]],
]
const EVENT_GROUPS = [
  ['Waiting for approval', ['pending']],
  ['Sent back', ['needs_changes', 'rejected']],
  ['On the schedule', ['verified']],
]

export default function AdminDashboard() {
  const usernameRef = useRef(null)
  const passwordRef = useRef(null)
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_STORAGE_KEY) || '')
  const [checkingSession, setCheckingSession] = useState(() => !!token)
  const [authed, setAuthed] = useState(false)
  const [role, setRole] = useState(null)
  const [username, setUsername] = useState(null)
  const [signInError, setSignInError] = useState(null)
  const [signingIn, setSigningIn] = useState(false)

  const [tab, setTab] = useState('events')
  const [events, setEvents] = useState([])
  const [filter, setFilter] = useState('')
  const [segments, setSegments] = useState([])
  const [roadError, setRoadError] = useState(false)
  const roadRequest = useRef(0)
  const eventRequest = useRef(0)
  const workspaceRef = useRef(null)
  const [busy, setBusy] = useState([]) // ids with a change in flight
  const [savedAt, setSavedAt] = useState(null)
  const [publishing, setPublishing] = useState(false)
  const [publication, setPublication] = useState(null)
  const [flash, toast] = useToast()
  const [ask, dialog] = useAsk()

  async function openConsole(sessionToken) {
    setEvents(await adminFetch('/api/admin/events', 'GET', null, sessionToken))
    setAuthed(true)
    reloadSegments()
    // The board still works without this; it then only shows the live release.
    adminFetch('/api/admin/snapshots/status', 'GET', null, sessionToken).then(status => setSavedAt(status.version), () => {})
  }

  // Reuse the session of this tab after a refresh.
  useEffect(() => {
    if (!token) return
    // The role only picks the screen. The Worker checks the session on every request.
    const claims = decodeJwtPayload(token)
    setRole(claims?.role || null)
    setUsername(claims?.username || null)
    if (claims?.role === 'festadmin') { setAuthed(true); setCheckingSession(false); return }
    openConsole(token)
      .catch(error => {
        // Keep the token when the server could not be asked: only a refusal ends the session.
        if (error.status === 401 || error.status === 403) {
          sessionStorage.removeItem(TOKEN_STORAGE_KEY)
          setToken('')
        } else setSignInError('Could not verify your session. Reload the page, or sign in again.')
      })
      .finally(() => setCheckingSession(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function login(event) {
    event.preventDefault()
    if (signingIn) return
    setSigningIn(true)
    setSignInError(null)
    try {
      const session = await adminFetch('/api/admin/login', 'POST', {
        username: usernameRef.current.value.trim(), password: passwordRef.current.value,
      })
      sessionStorage.setItem(TOKEN_STORAGE_KEY, session.access_token)
      setToken(session.access_token)
      setRole(session.role)
      setUsername(session.username)
      if (session.role === 'festadmin') setAuthed(true)
      else await openConsole(session.access_token)
    } catch (error) { setSignInError(error.message) }
    finally { setSigningIn(false) }
  }

  function logout() {
    // End the session on the server too; the sign-out itself never waits for it.
    if (token) adminFetch('/api/admin/logout', 'POST', null, token).catch(() => {})
    sessionStorage.removeItem(TOKEN_STORAGE_KEY)
    setToken('')
    setAuthed(false)
    setRole(null)
    setTab('events')
    setPublication(null)
  }

  // For a browser profile stuck on an old service worker or cache.
  async function hardResetAndRetry() {
    try {
      const workers = await navigator.serviceWorker?.getRegistrations() ?? []
      await Promise.all(workers.map(worker => worker.unregister()))
      if ('caches' in window) await Promise.all((await caches.keys()).map(key => caches.delete(key)))
    } catch { /* Reload anyway. */ }
    sessionStorage.removeItem(TOKEN_STORAGE_KEY)
    window.location.reload()
  }

  async function reloadSegments() {
    const request = ++roadRequest.current
    try {
      const response = await fetch(`${API_BASE}/api/road-segments`)
      if (!response.ok) throw new Error('Road status unavailable')
      const data = await response.json()
      if (!Array.isArray(data) || !data.every(s => typeof s?.id === 'string' &&
        typeof s.name === 'string' && typeof s.closed === 'boolean')) throw new Error('Invalid road status')
      if (request !== roadRequest.current) return
      setSegments(data)
      setRoadError(false)
    } catch {
      if (request === roadRequest.current) setRoadError(true)
    }
  }

  /** A new change is not covered by an earlier publish. */
  function markSaved() {
    setSavedAt(Date.now())
    setPublication(null)
  }

  /** Runs one saved change, blocks repeat clicks on the same item, then refreshes its list. */
  async function change(id, path, method, refresh) {
    if (busy.includes(id)) return
    setBusy(ids => [...ids, id])
    try {
      const result = await adminFetch(path, method, null, token)
      flash(result.message)
      markSaved()
      await refresh()
    } catch (error) { flash(error.message, true) }
    finally { setBusy(ids => ids.filter(item => item !== id)) }
  }

  function openSection(id) {
    setTab(id)
    // Start the new section at its top, but leave the board in view if it still is.
    const main = workspaceRef.current?.closest('.admin-main')
    if (main && main.scrollTop > workspaceRef.current.offsetTop) main.scrollTop = workspaceRef.current.offsetTop
  }

  // Approving several events quickly overlaps these; only the newest list is shown.
  async function reloadEvents() {
    const request = ++eventRequest.current
    const rows = await adminFetch('/api/admin/events', 'GET', null, token)
    if (request === eventRequest.current) setEvents(rows)
  }
  const eventPath = event => `/api/admin/events/${encodeURIComponent(event.id)}`
  const review = (event, decision) => change(event.id, `${eventPath(event)}/${decision}`, 'PATCH', reloadEvents)

  async function rejectEvent(event) {
    const reason = await ask({
      title: `Reject “${event.name}”?`, confirm: 'Reject event', danger: true, note: 'Reason (the organiser sees this)',
      body: event.status === 'verified' ? 'It leaves the schedule at the next publish and deploy.' : 'The organiser can edit it and submit it again.',
    })
    if (reason !== null) review(event, `reject?reason=${encodeURIComponent(reason)}`)
  }

  async function requestChanges(event) {
    const notes = await ask({
      title: `Send “${event.name}” back?`, confirm: 'Request changes', note: 'What needs to change?', noteRequired: true,
      body: event.status === 'verified' ? 'It leaves the schedule until you approve it again.' : null,
    })
    if (notes) review(event, `request-changes?notes=${encodeURIComponent(notes)}`)
  }

  async function deleteEvent(event) {
    const answer = await ask({ title: `Delete “${event.name}”?`, body: 'This cannot be undone.', confirm: 'Delete event', danger: true })
    if (answer !== null) change(event.id, eventPath(event), 'DELETE', reloadEvents)
  }

  async function toggleSegment(segment) {
    if (!segment.closed) {
      // A road's closure area covers every path inside it, which is often more than its name suggests.
      const cutOff = await import('../admin/closureEffect')
        .then(({ placesCutOff }) => placesCutOff(segments, segment)).catch(() => null)
      const answer = await ask({
        title: `Close ${segment.name}?`, confirm: 'Close road', danger: true,
        body: !cutOff ? 'Its effect on directions could not be checked.'
          : !cutOff.length ? 'Every place keeps a route from the main gate.'
          : `${cutOff.length} ${cutOff.length === 1 ? 'place loses' : 'places lose'} directions from the main gate: ${cutOff.join(', ')}.`,
      })
      if (answer === null) return
    }
    change(segment.id, `/api/admin/road-segments/${segment.id}/${segment.closed ? 'open' : 'close'}`, 'PATCH', reloadSegments)
  }

  async function addEvent(form) {
    await adminFetch('/api/admin/events', 'POST', eventPayload(form), token)
    markSaved()
    flash('Event saved. It is waiting for approval.')
    openSection('events')
    reloadEvents().catch(error => flash(error.message, true))
  }

  async function publishPublicData() {
    if (publishing) return
    setPublishing(true)
    setPublication(null)
    try {
      await adminFetch('/api/admin/snapshots/publish', 'POST', null, token)
      setPublication({ at: Date.now(), text: 'Public export is ready. Only approved events are included. Visitors get the changes after the snapshot is exported and deployed.' })
    } catch (error) {
      setPublication({ error: true, text: `Publication failed: ${error.message} Your saved changes remain intact; retry publishing.` })
    } finally { setPublishing(false) }
  }

  async function downloadQR(eventId) {
    try {
      const response = await fetch(`${API_BASE}/api/admin/events/${encodeURIComponent(eventId)}/qr`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!response.ok) throw new Error('Could not download the event QR.')
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = `${eventId}-qr.svg`
      link.click()
      URL.revokeObjectURL(url)
    } catch (error) { flash(error.message, true) }
  }

  if (checkingSession) {
    return (
      <div className="admin-fullpage">
        <div className="boot-gate-spinner" aria-hidden="true" />
        <p>Checking session…</p>
      </div>
    )
  }

  if (!authed) {
    return (
      <form className="staff-sign-in" onSubmit={login}>
        <h1>Staff sign-in</h1>
        {/* Uncontrolled on purpose: some Android autofill never updates React state. */}
        <label className="staff-field">
          <span>Username</span>
          <input ref={usernameRef} className="staff-input" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} />
        </label>
        <label className="staff-field">
          <span>Access key</span>
          <input ref={passwordRef} className="staff-input" type="password" autoComplete="current-password" />
        </label>
        {signInError && <p className="staff-note" role="alert">{signInError}</p>}
        <button type="submit" className="staff-button is-primary" disabled={signingIn}>{signingIn ? 'Signing in…' : 'Sign in'}</button>
        <button type="button" className="staff-button is-link" onClick={hardResetAndRetry}>Trouble signing in? Clear saved data and reload</button>
      </form>
    )
  }

  if (role === 'festadmin') {
    return (
      <Suspense fallback={<div className="admin-fullpage"><div className="boot-gate-spinner" aria-hidden="true" /></div>}>
        <FestAdminDashboard token={token} onLogout={logout} />
      </Suspense>
    )
  }

  const waiting = events.filter(event => event.status === 'pending').length
  const needle = filter.trim().toLowerCase()
  const shown = events.filter(event => !needle || `${event.name} ${event.department} ${event.location?.name} ${event.date}`.toLowerCase().includes(needle))

  return (
    <>
      <Board title="Campus administration" role="Super Admin" onLogout={logout}>
        <ReleaseRoute savedAt={savedAt} publication={publication} publishing={publishing} onPublish={publishPublicData} />
      </Board>
      <div className="staff-workspace" ref={workspaceRef}>
        <nav className="staff-nav" aria-label="Admin sections">
          {SECTIONS.map(([group, items]) => (
            <div key={group}>
              <p>{group}</p>
              {items.map(([id, label]) => (
                <button key={id} type="button" aria-pressed={tab === id} onClick={() => openSection(id)}>
                  {label}
                  {id === 'events' && waiting > 0 && <span className="staff-count" title="Waiting for approval">{waiting}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="staff-content">
          {tab === 'events' && (
            <section className="staff-panel is-wide">
              <div className="staff-panel-head">
                <h2>Events</h2>
                {events.length > 8 && (
                  <input className="staff-input" style={{ maxWidth: 280 }} type="search" aria-label="Find an event"
                    placeholder="Find an event" value={filter} onChange={event => setFilter(event.target.value)} />
                )}
              </div>
              {!events.length && <p className="staff-empty">No events yet. Add one here, or create a Fest Admin so a department can submit its own.</p>}
              {events.length > 0 && !shown.length && <p className="staff-empty">No event matches “{filter}”.</p>}
              {EVENT_GROUPS.map(([heading, statuses]) => {
                const rows = shown.filter(event => statuses.includes(event.status)).sort(byStart)
                return rows.length > 0 && (
                  <div className="staff-group" key={heading}>
                    <h3>{heading}</h3>
                    {rows.map(event => (
                      <EventRow key={event.id} event={event}>
                        {event.created_by_username && (
                          <p className="staff-quiet">
                            Submitted by {event.created_by_username}
                            {event.reviewed_by_username && `, reviewed by ${event.reviewed_by_username}`}
                          </p>
                        )}
                        <p className="staff-quiet">Poster file: <code>{`/posters/${event.id}-1.webp`}</code></p>
                        <div className="staff-actions">
                          {event.status !== 'verified' && (
                            <button type="button" className="staff-button is-primary" disabled={busy.includes(event.id)} onClick={() => review(event, 'verify')}>✓ Approve</button>
                          )}
                          <button type="button" className="staff-button" disabled={busy.includes(event.id)} onClick={() => requestChanges(event)}>Request changes</button>
                          {event.status !== 'rejected' && (
                            <button type="button" className="staff-button" disabled={busy.includes(event.id)} onClick={() => rejectEvent(event)}>Reject</button>
                          )}
                          <button type="button" className="staff-button" onClick={() => downloadQR(event.id)}>QR ↓</button>
                          <a className="staff-button is-link" href={`/event/${event.id}`} target="_blank" rel="noreferrer">Open event page</a>
                          <button type="button" className="staff-button is-link" disabled={busy.includes(event.id)} onClick={() => deleteEvent(event)}>Delete</button>
                        </div>
                      </EventRow>
                    ))}
                  </div>
                )
              })}
            </section>
          )}

          {tab === 'roads' && (
            <section className="staff-panel">
              <h2>Roads</h2>
              <p className="staff-lede">Toggle road segments on/off. Visitors&apos; directions change after you publish and deploy. Navigation needs an open route.</p>
              {roadError && (
                <div className="staff-note" role="alert">
                  Road status unavailable. Shown roads may be out of date.
                  <div className="staff-actions"><button type="button" className="staff-button" onClick={reloadSegments}>Retry road status</button></div>
                </div>
              )}
              <div className="staff-group">
                {segments.map(segment => (
                  <div className="staff-row" key={segment.id}>
                    <div>
                      <strong>{segment.name}</strong>{' '}
                      <span className="staff-tag" data-tone={segment.closed ? 'stop' : 'ok'}>{segment.closed ? 'Closed' : 'Open'}</span>
                      <p>{segment.closed ? 'Directions avoid this road. Some places may be unreachable.' : segment.description}</p>
                    </div>
                    <button type="button" className={`staff-button ${segment.closed ? '' : 'is-danger'}`}
                      disabled={roadError || busy.includes(segment.id)} aria-label={`${segment.closed ? 'Reopen' : 'Close'} ${segment.name}`}
                      onClick={() => toggleSegment(segment)}>
                      {segment.closed ? 'Reopen' : 'Close'}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {tab === 'add' && (
            <EventForm title="Add New Event" submitLabel="Save event for approval" busyLabel="Saving…" onSave={addEvent}
              posterHint="Posters and photos are added as files in the app release, after the event is saved." />
          )}

          <Suspense fallback={<p className="staff-empty">Loading…</p>}>
            {tab === 'app' && <AppSettings token={token} onSaved={markSaved} />}
            {tab === 'analytics' && <AdminAnalytics token={token} />}
            {tab === 'festadmins' && <ManageFestAdmins token={token} flash={flash} />}
            {tab === 'account' && (
              <AccountSettings token={token} currentUsername={username} onLogout={logout} flash={flash} onUsernameChanged={setUsername} />
            )}
            {tab === 'devtools' && <DevTools token={token} />}
          </Suspense>
        </div>
      </div>
      {dialog}
      {toast}
    </>
  )
}
