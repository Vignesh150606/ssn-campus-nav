import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getEvents } from '../api'
import { subscribe } from '../data/dataClient'
import { FEST_META, displayLocationName } from '../constants'
import { SkeletonScheduleList } from '../components/Skeleton'

// Secondary cache for the first paint when reopening the schedule. Replace it
// on each successful read, including an empty schedule after all events are
// removed, so a reopen does not briefly show deleted events.
const EVENTS_CACHE_KEY = 'ssn_campus_events_v1'

function loadEventsCache() {
  try {
    const raw = localStorage.getItem(EVENTS_CACHE_KEY)
    if (!raw) return null
    const { data, ts } = JSON.parse(raw)
    // Expire cache after 48 h so stale events don't linger indefinitely
    if (Date.now() - ts > 48 * 60 * 60 * 1000) return null
    return Array.isArray(data) ? data : null
  } catch { return null }
}

function saveEventsCache(events) {
  try {
    if (!Array.isArray(events)) return
    localStorage.setItem(EVENTS_CACHE_KEY, JSON.stringify({ data: events, ts: Date.now() }))
  } catch { /* storage quota exceeded or private mode — silently ignore */ }
}

// Format a YYYY-MM-DD date for display in local time.
function formatDate(raw) {
  if (!raw) return '—'
  try {
    // Append T00:00:00 so Date() parses it as local midnight, not UTC midnight
    // (which can shift the date by one day in UTC+5:30 zones)
    const d = new Date(`${raw.slice(0, 10)}T00:00:00`)
    if (isNaN(d.getTime())) return raw   // unparseable — show raw
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  } catch {
    return raw
  }
}

// Format "HH:MM" or "HH:MM:SS" to "HH:MM AM/PM"
function formatTime(raw) {
  if (!raw) return ''
  const m = /^(\d{1,2}):(\d{2})/.exec(raw)
  if (!m) return raw
  let h = parseInt(m[1], 10)
  const min = m[2]
  const ampm = h < 12 ? 'AM' : 'PM'
  if (h === 0) h = 12
  else if (h > 12) h -= 12
  return `${h}:${min} ${ampm}`
}

// Format the time slot — "10:00 AM – 5:00 PM"
function formatTimeRange(start, end) {
  const s = formatTime(start)
  const e = formatTime(end)
  if (!s && !e) return '—'
  if (!e) return s
  return `${s} – ${e}`
}

function venueName(event) {
  return displayLocationName(event.location || event.location_id)
}

export default function EventsList() {
  const [events, setEvents] = useState(() => loadEventsCache() || null)
  const [error, setError] = useState(null)

  useEffect(() => {
    // Phase 4A.1 fix: fetchEvents now lives entirely inside this effect
    // instead of a useCallback with an empty dependency array. The old
    // version's catch handler decided which error to show by reading the
    // outer `events` variable — a closure frozen at the very first render
    // — instead of the actual current state, which on a fresh visit (no
    // cache yet) is always `null` even after a later fetch succeeds. That
    // combined with a slow/cold backend is what produced "blank/stuck on
    // first load, fine after a refresh": the dashboard wasn't reading its
    // own latest state. `cancelled` also guards against a fetch resolving
    // after this page has been navigated away from.
    let cancelled = false
    const unsubscribe = subscribe('schedule', (data) => {
      if (cancelled) return
      setEvents(data)
      setError(null)
      saveEventsCache(data)
    })

    function fetchEvents() {
      getEvents()
        .then((data) => {
          if (cancelled) return
          setEvents(data)
          setError(null)
          saveEventsCache(data)
        })
        .catch((e) => {
          if (cancelled) return
          // API failed — keep showing whatever's already on screen (cache
          // or a prior successful fetch) and only surface the error if
          // there's genuinely nothing to show. `cur` is the real current
          // state, read through the updater so it's never stale.
          setEvents((cur) => {
            setError(!cur || cur.length === 0 ? e.message : null)
            return cur
          })
        })
    }

    fetchEvents()
    // The shared schedule subscription owns the 30-second foreground refresh.
    // A second page timer would revalidate the same snapshot between those ticks.

    // P1 — instantly refresh when admin approves an event from the same browser tab
    const handleAdminApproval = () => fetchEvents()
    window.addEventListener('campus:eventApproved', handleAdminApproval)

    return () => {
      cancelled = true
      unsubscribe()
      window.removeEventListener('campus:eventApproved', handleAdminApproval)
    }
  }, [])

  if (error && (!events || events.length === 0)) {
    return <div className="state-message">{error}</div>
  }
  if (!events) {
    return (
      <div className="schedule-scroll-container">
        <div className="schedule-page">
          <h1 className="schedule-heading">Fest Schedule</h1>
          <SkeletonScheduleList />
        </div>
      </div>
    )
  }

  return (
    // P2 — .schedule-scroll-container gives this page its own overflow-y: auto
    // so the full list scrolls naturally on mobile (no clipped cards).
    <div className="schedule-scroll-container">
      <div className="schedule-page">
        <h1 className="schedule-heading">Fest Schedule</h1>
        {events.length === 0 && (
          <div className="state-message" style={{ marginTop: 24 }}>No events posted yet — check back soon!</div>
        )}
        {events.map((event) => {
          const fest = FEST_META[event.fest] || { label: event.fest, color: '#6B7280' }
          return (
            <Link key={event.id} to={`/event/${event.id}`} className="schedule-card">
              <span className="fest-tag" style={{ background: fest.color }}>
                {fest.label}
              </span>
              <div className="event-title">{event.name}</div>
              <div className="event-meta-row">
                <div>
                  <span className="meta-label">Venue</span>
                  {venueName(event)}
                </div>
                <div>
                  <span className="meta-label">Date</span>
                  {formatDate(event.date)}
                </div>
                <div>
                  <span className="meta-label">Time</span>
                  {formatTimeRange(event.start_time, event.end_time)}
                </div>
              </div>
            </Link>
          )
        })}
      </div>
    </div>
  )
}
