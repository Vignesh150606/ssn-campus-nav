import { useEffect, useState } from 'react'
import EventForm from '../admin/EventForm'
import { useToast } from '../admin/feedback'
import { Board, EventRow } from '../admin/ui'
import { adminFetch, byStart, BLANK_EVENT_FORM, eventPayload } from './admin/adminShared'

/** A Fest Admin submits and edits their own events. An approved event is locked by the Worker. */
export default function FestAdminDashboard({ token, onLogout }) {
  const [events, setEvents] = useState(null)
  const [loadError, setLoadError] = useState(null)
  // null shows the list, {} a new event, and an event that event.
  const [editing, setEditing] = useState(null)
  const [flash, toast] = useToast()

  const load = () => adminFetch('/api/admin/events', 'GET', null, token)
    .then(rows => { setEvents(rows); setLoadError(null) }, error => setLoadError(error.message))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [token])

  async function save(form) {
    if (editing.id) {
      // Stored image addresses are not edited here, so they are not sent.
      const fields = { ...form }
      delete fields.poster_url
      delete fields.photo_urls
      await adminFetch(`/api/admin/events/${encodeURIComponent(editing.id)}`, 'PATCH', fields, token)
    } else {
      await adminFetch('/api/admin/events', 'POST', eventPayload(form), token)
    }
    flash('Saved. A Super Admin will review it.')
    setEditing(null)
    load()
  }

  // Keep only the form's own fields: the Worker's row has review data too.
  const initial = event => ({
    ...Object.fromEntries(Object.keys(BLANK_EVENT_FORM).map(key => [key, event[key] ?? BLANK_EVENT_FORM[key]])),
    location_id: event.location_id || event.location?.id || BLANK_EVENT_FORM.location_id,
  })

  return (
    <>
      <Board title="Fest schedule" role="Role: Fest Admin" onLogout={onLogout} />
      <div className="staff-workspace">
        <nav className="staff-nav" aria-label="Your schedule">
          <div>
            <button type="button" aria-pressed={!editing} onClick={() => setEditing(null)}>
              My Schedules {events && <span className="staff-count">{events.length}</span>}
            </button>
            <button type="button" aria-pressed={!!editing && !editing.id} onClick={() => setEditing({})}>+ Add Fest Schedule</button>
          </div>
        </nav>
        <div className="staff-content">
          {editing ? (
            <EventForm key={editing.id || 'new'} title={editing.id ? 'Edit event' : 'Add an event'}
              intro={editing.id ? 'Saving sends this back to a Super Admin for review.' : 'A Super Admin reviews it before visitors can see it.'}
              posterHint="To add a poster or photos, send the files to a Super Admin."
              initial={editing.id ? initial(editing) : BLANK_EVENT_FORM}
              submitLabel={editing.id ? 'Save (back to review)' : 'Submit (pending review)'} busyLabel="Saving…"
              onSave={save} onCancel={() => setEditing(null)} />
          ) : (
            <section className="staff-panel is-wide">
              <h2>My schedules</h2>
              {loadError && (
                <div className="staff-note" role="alert">
                  {loadError}
                  <div className="staff-actions"><button type="button" className="staff-button" onClick={load}>Try again</button></div>
                </div>
              )}
              {!events && !loadError && <p className="staff-empty">Loading…</p>}
              {events?.length === 0 && <p className="staff-empty">You haven&apos;t submitted anything yet. Choose “+ Add Fest Schedule” to start.</p>}
              {[...(events || [])].sort(byStart).map(event => (
                <EventRow key={event.id} event={event}>
                  {event.status === 'verified'
                    ? <p className="staff-quiet">To change an approved event, contact a Super Admin.</p>
                    : <div className="staff-actions"><button type="button" className="staff-button" onClick={() => setEditing(event)}>Edit</button></div>}
                </EventRow>
              ))}
            </section>
          )}
        </div>
      </div>
      {toast}
    </>
  )
}
