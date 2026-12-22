import { LOCATION_DISPLAY_NAMES, STATUS_LABEL } from '../pages/admin/adminShared'

export function Board({ title, role, onLogout, children }) {
  return (
    <div className="staff-board">
      <div className="staff-board-inner">
        <div className="staff-board-title">
          <h1>{title}</h1>
          <p>{role}</p>
          <button type="button" className="staff-sign-out" onClick={onLogout}>Sign out</button>
        </div>
        {children}
      </div>
    </div>
  )
}

const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const dayLabel = date => { const day = new Date(`${date}T00:00:00Z`); return Number.isNaN(day.getTime()) ? date : dayFormat.format(day) }

const TONE = { verified: 'ok', pending: 'wait', needs_changes: 'wait', rejected: 'stop' }
const NOTE_PREFIX = { needs_changes: 'Requested changes: ', rejected: 'Reason: ' }

/** One line of the timetable. Children are the row's own lines and actions. */
export function EventRow({ event, children }) {
  const note = event.review_notes || event.rejection_reason
  return (
    <article className="staff-event-row">
      <div className="staff-when"><b>{dayLabel(event.date)}</b><span>{event.start_time}–{event.end_time}</span></div>
      <div className="staff-what">
        <h4>{event.name}</h4>
        <span className="staff-tag" data-tone={TONE[event.status]}>{STATUS_LABEL[event.status] || event.status}</span>
        <p>{event.location?.name || LOCATION_DISPLAY_NAMES[event.location_id] || 'Venue not set'}, {event.fest}</p>
        {note && <p className="staff-review">{NOTE_PREFIX[event.status] || 'Note: '}{note}</p>}
        {children}
      </div>
    </article>
  )
}
