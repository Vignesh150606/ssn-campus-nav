/**
 * EventPage.jsx — Full-page event details screen.
 *
 * Phase 8:  Directions → Route Preview Panel (no tiny embedded map)
 * Phase 10: Banner, description, photo gallery, contact, registration
 * Phase 11: Room / Floor / Wing displayed; passed to Home.jsx on navigation
 * Phase 12: Fest Schedule Directions → uses same nav flow
 * Phase 13: printed QR (admin download) → this page → Details → Navigation
 */
import { useEffect, useState, useMemo, useCallback } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import { getEvent, getEvents, getLocation, getRoute, getRouteSync, getVisitorRoute, getVisitorRouteSync } from '../api'
import { subscribe } from '../data/dataClient'
import { track } from '../analytics/analyticsClient'
import { useLocationContext } from '../context/LocationContext'
import { useVoiceGuidance } from '../hooks/useVoiceGuidance'
import { haversine } from '../utils/geo'
import { campusDay } from '../utils/campusDate'
import { isSafeUrl } from '../utils/url'
import { FEST_META, displayLocationName } from '../constants'
import Icon from '../components/Icon'
import { instinctArchiveById, INSTINCTS_ARCHIVE_TITLE } from '../data/instinctsArchive'
import { eventPosters } from '../data/eventPosters'
import { formatEventDate, formatEventTime } from '../utils/eventDateTime'

const ENTRY_ID = 'main-gate'

async function loadEvent(id, options) {
  const archived = instinctArchiveById.get(id)
  if (!archived) return getEvent(id, options)
  const location = archived.location_id ? await getLocation(archived.location_id) : null
  return { ...archived, location }
}

function fmt(m) {
  if (m == null) return '—'
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`
}

// ── Photo Lightbox ──────────────────────────────────────────────────────────
function PhotoLightbox({ photos, startIdx, onClose }) {
  const [idx, setIdx] = useState(startIdx)
  const prev = useCallback(() => setIdx(i => Math.max(0, i - 1)), [])
  const next = useCallback(() => setIdx(i => Math.min(photos.length - 1, i + 1)), [photos.length])

  useEffect(() => {
    const handler = e => {
      if (e.key === 'Escape')       onClose()
      else if (e.key === 'ArrowLeft')  prev()
      else if (e.key === 'ArrowRight') next()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose, prev, next])

  return (
    <div className="photo-lightbox" onClick={onClose}>
      <button className="photo-lightbox-close" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
      <img
        src={photos[idx].file}
        alt={photos[idx].alt}
        onClick={e => e.stopPropagation()}
        draggable={false}
      />
      {photos.length > 1 && (
        <>
          <button className="lightbox-nav left"  onClick={e => { e.stopPropagation(); prev() }} aria-label="Previous">‹</button>
          <button className="lightbox-nav right" onClick={e => { e.stopPropagation(); next() }} aria-label="Next">›</button>
          <div className="lightbox-counter">{idx + 1} / {photos.length}</div>
        </>
      )}
    </div>
  )
}

export default function EventPage() {
  const { eventId }  = useParams()
  const navigate     = useNavigate()

  const [event,         setEvent]         = useState(null)
  const [loadError,     setLoadError]     = useState(null)
  const [routePreview,  setRoutePreview]  = useState(null)   // {path,dist,eta}
  const [routeLoading,  setRouteLoading]  = useState(false)
  const [routeError,    setRouteError]    = useState(null)
  const [previewOpen,   setPreviewOpen]   = useState(false)
  const [lightboxIdx,   setLightboxIdx]   = useState(null)
  const [nearbyEvents,  setNearbyEvents]  = useState([])
  const [failedPhotos,  setFailedPhotos]  = useState(() => new Set())
  const [shownBanner,   setShownBanner]   = useState(null)

  const {
    setRoute, start: startTracking, tracking, acquiringGps, position, accuracy,
    hasRoute, remainingDist, remainingPath, offRoute,
  } = useLocationContext()

  const voice = useVoiceGuidance({
    tracking, hasRoute, remainingDist, remainingPath, offRoute,
  })

  // Phase 4A.1 fix: a single failed getEvent() used to be permanent — the
  // only way to recover was to leave this page and come back (effectively
  // the same as a manual refresh), which is exactly the "event only shows
  // up after a refresh" symptom. The shared schedule subscription refreshes
  // both pages, with a manual Retry button as a fallback below. No repeated
  // live-API attempts: the shared snapshot subscription owns recovery.
  // Phase X — Feature 2 (Analytics). Event pages are reached almost
  // exclusively by scanning the printed QR code for that event (see
  // utils/qr_generator.py) — there's no separate "QR scan" browser event
  // to hook, so a page view here is the proxy used for the "Most used QR
  // codes" metric. Deliberately its own effect (not folded into the
  // load/retry effect below) so a retry never double-counts a view.
  useEffect(() => {
    if (!instinctArchiveById.has(eventId)) track('event_page_view', { event_id: eventId })
  }, [eventId])

  const [retryAttempt, setRetryAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    let generation = 0
    setEvent(null); setLoadError(null)
    setRoutePreview(null); setPreviewOpen(false)
    setNearbyEvents([])

    function load(refresh = false) {
      const current = ++generation
      loadEvent(eventId, { refresh })
        .then((data) => {
          if (cancelled || current !== generation) return
          setEvent(data)
          setLoadError(null)
          setFailedPhotos(new Set())
        })
        .catch((e) => {
          if (cancelled || current !== generation) return
          if (e.status === 404) setEvent(null)
          setLoadError(e.message)
        })
    }
    const unsubscribe = subscribe('schedule', () => load())
    load(retryAttempt > 0)

    return () => { cancelled = true; unsubscribe() }
  }, [eventId, retryAttempt])

  // Phase 2 — load same-day events within 300m of this venue
  useEffect(() => {
    if (!event?.location || event.archiveUrl) return
    const today = campusDay()
    getEvents().then(evs => {
      const nearby = evs
        .filter(e => e.id !== event.id && e.date === today && e.location)
        .filter(e => haversine(event.location.lat, event.location.lng, e.location.lat, e.location.lng) < 300)
        .slice(0, 4)
      setNearbyEvents(nearby)
    }).catch(() => {})
  }, [event])

  // ── Route preview (Phase 8) ────────────────────────────────────────────
  const handleGetDirections = useCallback(async () => {
    if (!event?.location) return
    if (!tracking) startTracking()
    setRouteLoading(true); setRouteError(null)
    try {
      const live = tracking && !acquiringGps && position
        ? await getVisitorRoute(position.lat, position.lng, event.location.id, accuracy)
        : null
      const r = live ?? await getRoute(ENTRY_ID, event.location.id)
      if (r.blocked) throw new Error(r.warning)
      setRoutePreview({ path: r.path, dist: r.distance_m, eta: r.eta_minutes, fromGate: !live })
      setPreviewOpen(true)
    } catch (e) {
      setRouteError(e.message)
    } finally {
      setRouteLoading(false)
    }
  }, [event, tracking, acquiringGps, position, accuracy, startTracking])

  // ── Start Navigation (Phase 11: carry room info to Home) ──────────────
  const handleStartNavigation = useCallback(() => {
    if (!routePreview || !event?.location) return
    const { id, lat, lng } = event.location
    let live
    let route
    try {
      live = tracking && !acquiringGps && position
        ? getVisitorRouteSync(position.lat, position.lng, id, accuracy)
        : null
      route = live ?? getRouteSync(ENTRY_ID, id)
      if (route.blocked) throw new Error(route.warning)
    } catch (error) {
      setRouteError(error.message)
      return
    }
    voice.resetForNewRoute()
    // Keep room information with the active route instead of browser history.
    const eventInfo = {
      room:     event.room_number  || null,
      floor:    event.floor        || null,
      wing:     event.wing         || null,
      building: event.building     || (event.location ? displayLocationName(event.location) : null),
      name:     event.name,
    }
    setRoute(route.path, lat, lng, id, eventInfo, !live)
    if (!tracking) startTracking()
    navigate('/')
  }, [routePreview, event, voice, setRoute, tracking, acquiringGps, position, accuracy, startTracking, navigate])

  // ── Distance from user to venue ───────────────────────────────────────
  const distToVenue = useMemo(() => {
    if (!position || !event?.location) return null
    return haversine(position.lat, position.lng, event.location.lat, event.location.lng)
  }, [position, event])

  // Visitors only see static files. Stored upload or pasted addresses are ignored.
  const posterFiles = eventPosters(event?.id)
  const photos = posterFiles.filter(photo => !failedPhotos.has(photo.file))
  const banner = photos.find(photo => photo === posterFiles[0])
  const hasPoster = Boolean(banner) && shownBanner === banner.file
  const hidePhoto = file => { setLightboxIdx(null); setFailedPhotos(failed => new Set(failed).add(file)) }
  const registrationLink = isSafeUrl(event?.registration_link) ? event.registration_link : null
  const archiveUrl = isSafeUrl(event?.archiveUrl) ? event.archiveUrl : null

  // ── Loading / error states ────────────────────────────────────────────
  if (loadError) return (
    <div className="event-page-v2" style={{ padding: 24, textAlign: 'center' }}>
      <div className="state-message" style={{ marginBottom: 16 }}>{loadError}</div>
      <button
        type="button"
        className="event-nav-btn primary"
        style={{ marginBottom: 14 }}
        onClick={() => { setLoadError(null); setRetryAttempt((a) => a + 1) }}
      >
        Retry
      </button>
      <div><Link to="/events" className="event-back-link">Back to events</Link></div>
    </div>
  )
  if (!event) return (
    <div className="event-page-v2">
      <div className="state-message">Loading event…</div>
    </div>
  )

  const fest = FEST_META?.[event.fest] || { label: event.fest || 'Event', color: '#6B7280' }
  return (
    <div className="event-page-v2">
      {/* Lightbox */}
      {lightboxIdx !== null && photos[lightboxIdx] && (
        <PhotoLightbox
          photos={photos}
          startIdx={lightboxIdx}
          onClose={() => setLightboxIdx(null)}
        />
      )}

      {/* ── Banner ── */}
      <div className={`event-banner${hasPoster ? ' has-poster' : ''}`}>
        {banner && <img key={banner.file} className="event-banner-img" src={banner.file} alt={banner.alt}
          onLoad={() => setShownBanner(banner.file)} onError={() => hidePhoto(banner.file)} />}
        {hasPoster && <div className="event-banner-overlay" />}
        <div className="event-banner-content">
          <div className="event-banner-tags">
            <span className="event-fest-tag" style={{ background: fest.color }}>
              {archiveUrl ? INSTINCTS_ARCHIVE_TITLE : fest.label}
            </span>
            {event.category && (
              <span className="event-category-tag">{event.category}</span>
            )}
          </div>
          <h1 className="event-title-large">{event.name}</h1>
          <div className="event-banner-meta-row">
            <span>{formatEventDate(event.date)}</span>
            <span>{[formatEventTime(event.start_time), formatEventTime(event.end_time)].filter(Boolean).join(' – ') || 'Time TBA'}{archiveUrl && event.start_time && ' IST'}</span>
            {event.department && <span>{event.department}</span>}
          </div>
        </div>
      </div>

      {/* ── Content ── */}
      <div className="event-content">

        {/* Quick detail chips */}
        {!archiveUrl && <div className="event-card event-quick-row">
          {event.organizer && (
            <div className="event-quick-item">
              <div className="event-quick-label">Organiser</div>
              <div className="event-quick-value">{event.organizer}</div>
            </div>
          )}
          <div className="event-quick-item">
            <div className="event-quick-label">Open to</div>
            <div className="event-quick-value">
              {event.open_to_external ? 'All colleges' : 'SSN only'}
            </div>
          </div>
          {event.category && (
            <div className="event-quick-item">
              <div className="event-quick-label">Category</div>
              <div className="event-quick-value">{event.category}</div>
            </div>
          )}
        </div>}

        {/* Description */}
        {event.description && (
          <div className="event-card">
            <div className="event-card-title">About This Event</div>
            <div className="event-description-text">{event.description}</div>
          </div>
        )}

        {/* Photo gallery */}
        {photos.length > 0 && (
          <div className="event-card">
            <div className="event-card-title">Posters and photos ({photos.length})</div>
            <div className="event-photo-carousel">
              {photos.map((photo, i) => (
                <button type="button" key={photo.file} className="event-photo-item"
                  aria-label={'Open ' + photo.alt} onClick={() => setLightboxIdx(i)}>
                  <img src={photo.file} alt="" loading="lazy" decoding="async" onError={() => hidePhoto(photo.file)} />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Contact & Registration */}
        {(event.contact_info || registrationLink || archiveUrl) && (
          <div className="event-card">
            <div className="event-card-title">More Info</div>
            {event.contact_info && (
              <div className="event-info-row">
                <span className="event-info-label">Contact</span>
                <span className="event-info-value">{event.contact_info}</span>
              </div>
            )}
            {archiveUrl && (
              <a href={archiveUrl} target="_blank" rel="noreferrer" className="event-reg-link">Official Instincts ’26 schedule</a>
            )}
            {registrationLink && (
              <div className="event-info-row">
                <span className="event-info-label">Register</span>
                <a
                  href={registrationLink}
                  target="_blank"
                  rel="noreferrer"
                  className="event-reg-link"
                >
                  Register now
                </a>
              </div>
            )}
          </div>
        )}

        {/* Venue + Room/Floor/Wing (Phase 11) + Navigation */}
        <div className="event-card">
          <div className="event-card-title">Venue & Directions</div>

          {/* Location row */}
          <div className="event-location-row">
            <span className="event-location-icon"><Icon name="pin" /></span>
            <div>
              <div className="event-location-name">{event.venue || displayLocationName(event.location || event.location_id)}</div>
              {archiveUrl && event.building?.startsWith('SNU AB') && event.location && (
                <div className="event-location-dist">Directions end at the SNU Academic Block map pin.</div>
              )}
              {distToVenue != null && (
                <div className="event-location-dist">{fmt(distToVenue)} from your location</div>
              )}
            </div>
          </div>

          {/* Phase 11: Room / Floor / Wing */}
          {(event.building || event.room_number || event.floor || event.wing) && (
            <div className="event-room-card">
              {event.building && (
                <div className="event-room-row">
                  <span className="event-room-label">Building</span>
                  <span className="event-room-value">{event.building}</span>
                </div>
              )}
              {event.room_number && (
                <div className="event-room-row">
                  <span className="event-room-label">Room</span>
                  <span className="event-room-value">{event.room_number}</span>
                </div>
              )}
              {event.floor && (
                <div className="event-room-row">
                  <span className="event-room-label">Floor</span>
                  <span className="event-room-value">{event.floor}</span>
                </div>
              )}
              {event.wing && (
                <div className="event-room-row">
                  <span className="event-room-label">Wing</span>
                  <span className="event-room-value">{event.wing}</span>
                </div>
              )}
              {event.floor && (
                <div className="event-room-hint">
                  Proceed to the {event.floor}
                  {event.wing ? ` and take the ${event.wing} corridor` : ''}.
                </div>
              )}
            </div>
          )}

          {/* Route preview panel (Phase 8 — no tiny map) */}
          {!event.location ? (
            <p className="event-location-dist">Directions are unavailable for this venue.</p>
          ) : !previewOpen ? (
            <div className="event-nav-section" style={{ marginTop: 14 }}>
              <button
                className="event-nav-btn primary"
                onClick={handleGetDirections}
                disabled={routeLoading}
              >
                <Icon name="route" size={19} /> {routeLoading ? 'Calculating Route…' : 'Get Directions'}
              </button>
              {routeError && (
                <div style={{ color: 'var(--danger)', fontSize: '0.82rem', marginTop: 8 }}>
                  {routeError}
                </div>
              )}
            </div>
          ) : (
            <div className="event-route-preview">
              <div className="event-route-info-row">
                <div className="event-route-stat">
                  <div className="event-route-stat-value">{fmt(routePreview?.dist)}</div>
                  <div className="event-route-stat-label">Distance</div>
                </div>
                <div className="event-route-stat">
                  <div className="event-route-stat-value">
                    {routePreview?.eta != null ? `~${routePreview.eta} min` : '—'}
                  </div>
                  <div className="event-route-stat-label">Walking time</div>
                </div>
                <div className="event-route-stat">
                  <div className="event-route-stat-value" style={{ fontSize: '0.85rem' }}>
                    {routePreview?.fromGate ? 'Main Gate' : 'Your location'}
                  </div>
                  <div className="event-route-stat-label">Starting from</div>
                </div>
              </div>

              {routeError && <p className="preview-notice" role="alert">{routeError}</p>}
              <div className="event-nav-section">
                <button className="event-nav-btn primary" onClick={handleStartNavigation}>
                  <Icon name="route" size={18} /> Start Navigation
                </button>
                <button className="event-nav-btn secondary" onClick={() => setPreviewOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Share card */}
        <div className="event-card event-qr-row">
          <div>
            <div className="event-card-title">Share this event</div>
            {/* Phase 4.2.1 — deep link share button */}
            <button
              onClick={async () => {
                const link = `${window.location.origin}/event/${event.id}`
                try {
                  if (navigator.share) {
                    await navigator.share({ title: event.name, text: `Check out ${event.name} at SSN!`, url: link })
                  } else {
                    await navigator.clipboard.writeText(link)
                    alert('Event link copied to clipboard!')
                  }
                } catch { /* user cancelled */ }
              }}
              style={{
                marginTop: 10, padding: '7px 16px', borderRadius: 999,
                background: 'var(--brand)', color: '#fff', border: 'none',
                fontFamily: 'var(--font-display)', fontWeight: 600,
                fontSize: '0.78rem', cursor: 'pointer',
              }}
            >
              <Icon name="share" size={15} /> Share Event Link
            </button>
          </div>
        </div>

        {/* Phase 2 — Nearby events (same-day, within 300m) */}
        {nearbyEvents.length > 0 && (
          <div className="event-card">
            <div className="event-card-title">Nearby Events Today</div>
            {nearbyEvents.map(ev => {
              const f = FEST_META?.[ev.fest] || { label: ev.fest, color: '#6B7280' }
              return (
                <Link key={ev.id} to={`/event/${ev.id}`} className="nearby-event-row">
                  <span className="nearby-event-tag" style={{ background: f.color }}>{f.label}</span>
                  <div className="nearby-event-info">
                    <div className="nearby-event-name">{ev.name}</div>
                    <div className="nearby-event-meta">{displayLocationName(ev.location)} · {ev.start_time}–{ev.end_time}</div>
                  </div>
                  <span className="nearby-event-arrow">›</span>
                </Link>
              )
            })}
          </div>
        )}

        {/* Back link */}
        <div style={{ textAlign: 'center', padding: '8px 0 32px' }}>
          <Link to="/events" className="event-back-link">All events</Link>
        </div>

      </div>
    </div>
  )
}
