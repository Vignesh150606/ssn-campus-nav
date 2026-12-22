import { useRef, useState } from 'react'
import { BLANK_EVENT_FORM, LOCATION_DISPLAY_NAMES, LOCATION_IDS } from '../pages/admin/adminShared'

const REQUIRED = {
  name: 'Event name', description: 'Description', fest: 'Fest', department: 'Organising department',
  date: 'Date', start_time: 'Start time', end_time: 'End time',
}
// The Worker rejects anything longer.
const MAX_LENGTH = {
  name: 160, fest: 80, department: 100, organizer: 160, category: 80, contact_info: 160,
  building: 120, room_number: 80, floor: 80, wing: 80,
}

/** The event fields shared by Super Admins and Fest Admins. `onSave` receives the values and may throw. */
export default function EventForm({ title, intro, posterHint, initial = BLANK_EVENT_FORM, submitLabel, busyLabel, onSave, onCancel }) {
  const [form, setForm] = useState(initial)
  const [error, setError] = useState(null)
  const [invalid, setInvalid] = useState([])
  const [saving, setSaving] = useState(false)
  const root = useRef(null)

  const change = event => {
    const { name, type, value, checked } = event.target
    setForm(current => ({ ...current, [name]: type === 'checkbox' ? checked : value }))
  }
  const reject = (keys, message) => {
    setInvalid(keys)
    setError(message)
    root.current?.elements[keys[0]]?.focus()
  }

  async function submit(event) {
    event.preventDefault()
    if (saving) return
    const missing = Object.keys(REQUIRED).filter(key => !form[key]?.trim())
    if (missing.length) return reject(missing, `Please fill in: ${missing.map(key => REQUIRED[key]).join(', ')}`)
    if (form.start_time >= form.end_time) return reject(['end_time'], 'End time must be after start time on the same day.')
    setInvalid([])
    setError(null)
    setSaving(true)
    try { await onSave(form) }
    catch (failure) { setError(failure.message) }
    finally { setSaving(false) }
  }

  const input = (name, label, props = {}) => (
    <label className="staff-field">
      <span>{label}</span>
      <input className="staff-input" type="text" name={name} value={form[name]} onChange={change}
        maxLength={MAX_LENGTH[name]} aria-required={name in REQUIRED || undefined} aria-invalid={invalid.includes(name) || undefined} {...props} />
    </label>
  )

  return (
    <form className="staff-form" ref={root} onSubmit={submit} noValidate>
      <h2>{title}</h2>
      {intro && <p className="staff-lede">{intro}</p>}
      {input('name', 'Event name')}
      <label className="staff-field">
        <span>Description</span>
        <textarea className="staff-input" rows={4} maxLength={4000} name="description" value={form.description} onChange={change}
          aria-required aria-invalid={invalid.includes('description') || undefined} />
      </label>
      <div className="staff-pair">
        {input('fest', 'Fest', { list: 'staff-fests' })}
        {input('category', 'Category (optional)', { list: 'staff-categories' })}
        {input('department', 'Organising department')}
        {input('organizer', 'Organiser or club (optional)')}
      </div>
      <datalist id="staff-fests"><option value="Invente" /><option value="Instincts" /></datalist>
      <datalist id="staff-categories"><option value="Workshop" /><option value="Competition" /><option value="Performance" /><option value="Exhibition" /></datalist>

      <fieldset>
        <legend>When and where</legend>
        <div className="staff-pair">
          {input('date', 'Date', { type: 'date' })}
          {input('start_time', 'Start time', { type: 'time' })}
          {input('end_time', 'End time', { type: 'time' })}
        </div>
        <label className="staff-field">
          <span>Venue</span>
          <select className="staff-input" name="location_id" value={form.location_id} onChange={change}>
            {LOCATION_IDS.map(id => <option key={id} value={id}>{LOCATION_DISPLAY_NAMES[id] || id}</option>)}
          </select>
        </label>
        <div className="staff-pair">
          {input('building', 'Building (optional)', { placeholder: 'EEE Block' })}
          {input('room_number', 'Room (optional)', { placeholder: 'EEE-302' })}
          {input('floor', 'Floor (optional)', { placeholder: '3rd floor' })}
          {input('wing', 'Wing (optional)', { placeholder: 'Left wing' })}
        </div>
      </fieldset>

      <fieldset>
        <legend>Contact and entry</legend>
        {input('contact_info', 'Contact email or phone (staff only, optional)')}
        <label className="staff-field">
          <span>Registration link (URL)</span>
          <input className="staff-input" type="url" name="registration_link" value={form.registration_link} onChange={change} placeholder="https://…" />
        </label>
        <label className="staff-check">
          <input type="checkbox" name="open_to_external" checked={form.open_to_external} onChange={change} />
          Open to visitors from other colleges
        </label>
      </fieldset>

      <p className="staff-lede">{posterHint}</p>
      {error && <p className="staff-note" role="alert">{error}</p>}
      <div className="staff-actions">
        <button type="submit" className="staff-button is-primary" disabled={saving}>{saving ? busyLabel : submitLabel}</button>
        {onCancel && <button type="button" className="staff-button" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  )
}
