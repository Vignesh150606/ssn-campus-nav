import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigationType } from 'react-router-dom'
import { getEvents } from '../api'
import { subscribe } from '../data/dataClient'
import { FEST_META, displayLocationName } from '../constants'
import { SkeletonScheduleList } from '../components/Skeleton'
import { useOnlineStatus } from '../offline/useOnlineStatus'
import { instinctsArchive, INSTINCTS_ARCHIVE_TITLE } from '../data/instinctsArchive'
import { formatEventDate, formatEventTime } from '../utils/eventDateTime'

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

function venueName(event) {
  return event.venue || displayLocationName(event.location || event.location_id)
}

function ScheduleDays({ events }) {
  const eventsByDate = new Map()
  for (const event of events) {
    const date = event.date?.slice(0, 10) || ''
    const day = eventsByDate.get(date)
    if (day) day.push(event)
    else eventsByDate.set(date, [event])
  }

  return [...eventsByDate].map(([date, day]) => (
    <section className="schedule-day" key={date} aria-label={formatEventDate(date)}>
      <h3>{formatEventDate(date)}</h3>
      <div className="schedule-list">
        {day.map(event => (
          <Link key={event.id} to={`/event/${event.id}`} className="schedule-card">
            <span className="schedule-time">
              <strong>{formatEventTime(event.start_time) || 'Time TBA'}</strong>
              {event.end_time && <small>to {formatEventTime(event.end_time)}</small>}
            </span>
            <span className="schedule-summary">
              <strong className="event-title">{event.name}</strong>
              <small>{venueName(event)}</small>
              {event.fest && !event.archiveUrl && <small>{FEST_META[event.fest]?.label || event.fest}</small>}
            </span>
            <span className="schedule-chevron" aria-hidden="true">›</span>
          </Link>
        ))}
      </div>
    </section>
  ))
}

export default function EventsList() {
  const { key } = useLocation()
  const navigationType = useNavigationType()
  const scrollRef = useRef(null)
  const [events, setEvents] = useState(() => loadEventsCache() || null)
  const [error, setError] = useState(null)
  const { online } = useOnlineStatus()

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    const storageKey = 'ssn_schedule_scroll:' + key
    if (navigationType === 'POP') {
      try {
        const top = Number(sessionStorage.getItem(storageKey)) || 0
        scroll.scrollTo({ top, behavior: 'instant' })
      } catch { /* Storage is optional. */ }
    }
    const save = () => {
      try { sessionStorage.setItem(storageKey, String(scroll.scrollTop)) } catch { /* Storage is optional. */ }
    }
    scroll.addEventListener('scroll', save, { passive: true })
    window.addEventListener('pagehide', save)
    return () => {
      save()
      scroll.removeEventListener('scroll', save)
      window.removeEventListener('pagehide', save)
    }
  }, [key, navigationType])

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
    // The shared snapshot client owns foreground refreshes.

    // P1 — instantly refresh when admin approves an event from the same browser tab
    const handleAdminApproval = () => fetchEvents()
    window.addEventListener('campus:eventApproved', handleAdminApproval)

    return () => {
      cancelled = true
      unsubscribe()
      window.removeEventListener('campus:eventApproved', handleAdminApproval)
    }
  }, [])

  return (
    // P2 — .schedule-scroll-container gives this page its own overflow-y: auto
    // so the full list scrolls naturally on mobile (no clipped cards).
    <div className="schedule-scroll-container" ref={scrollRef}>
      <div className="schedule-page">
        <h1 className="schedule-heading">Fest Schedule</h1>
        <section aria-labelledby="published-schedule-title">
          <h2 id="published-schedule-title" className="schedule-section-heading">Published events</h2>
          {online === false && events?.length > 0 && (
            <p className="schedule-offline-note" role="status">Showing the saved schedule. Recent changes may be missing.</p>
          )}
          {error && !events?.length && <p className="schedule-offline-note" role="status">{error}</p>}
          {!error && !events && <SkeletonScheduleList />}
          {events?.length === 0 && !error && <p className="schedule-offline-note">No current events posted.</p>}
          {events && <ScheduleDays events={events} />}
        </section>
        <section className="schedule-archive" aria-labelledby="instincts-archive-title">
          <h2 id="instincts-archive-title" className="schedule-section-heading">{INSTINCTS_ARCHIVE_TITLE}</h2>
          <p className="schedule-offline-note">March 12–14, 2026 · Times in IST</p>
          <ScheduleDays events={instinctsArchive} />
        </section>
      </div>
    </div>
  )
}
