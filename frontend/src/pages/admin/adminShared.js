// Shared between AdminDashboard.jsx (Super Admin), FestAdminDashboard.jsx,
// and admin/ManageFestAdmins.jsx — pulled out during the RBAC redesign so
// the location list, styles, and JWT-fetch helper have exactly one source
// instead of drifting between the Super Admin and Fest Admin dashboards.
import { API_BASE } from '../../apiBase'
import { LOCATION_NAME_OVERRIDES } from '../../constants'
import locations from '../../../public/data/locations.json'
import { noteAdminMutation } from '../../data/dataClient'

// Phase 3 — JWT bearer auth (replaces the old shared `?secret=` query param).
export async function adminFetch(path, method = 'GET', body = null, token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {}
  if (body) headers['Content-Type'] = 'application/json'
  let res
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : null,
    })
  } catch {
    // Backend unreachable (cold start, offline, DNS, etc.) — distinct from
    // an authenticated-but-rejected response, so callers can tell the two
    // apart instead of treating "server didn't answer" the same as
    // "your session is invalid".
    const err = new Error('Could not reach the server. Please check your connection and try again.')
    err.status = 0
    throw err
  }
  if (!res.ok) {
    const d = await res.json().catch(() => ({}))
    const err = new Error(d.detail || `Error ${res.status}`)
    err.status = res.status
    throw err
  }
  const data = await res.json()
  noteAdminMutation(path, method)
  return data
}

export const TOKEN_STORAGE_KEY = 'ssn_admin_token_v1'

// Decodes the JWT payload (username/role/sub) client-side so the UI knows
// which dashboard to render immediately on page load, without waiting on
// a network round trip. NOT a security check — the backend independently
// verifies the token's signature and re-checks role/disabled on every
// real request (see auth.py); a forged/edited payload here would just
// make the UI briefly show the wrong screen, not grant any actual access.
export function decodeJwtPayload(token) {
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(base64))
  } catch {
    return null
  }
}

// RBAC redesign — status now has 4 states instead of 3. 'verified' is kept
// as the internal/DB value for "Approved" (not renamed — see the schema
// migration's comment for why), STATUS_LABEL is what the UI shows instead.
export const STATUS_LABEL = { verified: 'Approved', pending: 'Pending Review', rejected: 'Rejected', needs_changes: 'Needs Changes' }

// Bundle the same venue catalog as the Worker, without a login-time fetch.
export const LOCATION_IDS = locations.map(place => place.id)
export const LOCATION_DISPLAY_NAMES = {
  ...Object.fromEntries(locations.map(place => [place.id, place.name])),
  'main-gate':          'Main Gate',
  'parking':            'Parking',
  'admin-block':        'Admin Block',
  'central-library':    'Central Library',
  'eee-block':          'EEE Block',
  'cse-block':          'CSE Block',
  'ece-block':          'ECE Block',
  'it-block':           'IT Block',
  'mech-block':         'Mech Block',
  'civil-block':        'Civil Block',
  'biomed-block':       'BME Block',
  'chemical-block':     'Chemical Block',
  'tcs-auditorium':     'Main Auditorium',
  'mini-hall-1':        'Mini Auditorium',   // was: Mini Hall 1
  'food-rishabhs':      "Rishabh's",
  'food-snowcube':      'Snow Cube',
  'food-metro':         'Metro',
  'food-pr':            'PR (Food Court)',
  'boys-hostel-gate':   'Boys Hostel Gate',
  'boys-hostel-office': 'Boys Hostel Office',
  'girls-hostel':       'Girls Hostel',
  'medical-center':     'Medical Center',
  'cdc-block':          'CDC Block',
  'ssn-fountain':       'SSN Fountain',
  'snu-academic':       'SNU Academic Block',
  'main-canteen':       'Main Canteen',
  // Priority 4 — these three always come from the single shared map in
  // constants.js so this list can't silently drift out of sync with the
  // rest of the app (Fest Schedule, Search, Map, Food Menu, etc).
  ...LOCATION_NAME_OVERRIDES,
}

export const BLANK_EVENT_FORM = {
  name: '', fest: 'Invente', department: '', location_id: 'tcs-auditorium',
  date: '', start_time: '', end_time: '', description: '', open_to_external: true,
  organizer: '', category: '', contact_info: '', registration_link: '',
  poster_url: '', photo_urls: '',
  building: '', room_number: '', floor: '', wing: '',
}

/** The body for a new event. Optional place details are null, not empty text. */
export const eventPayload = form => ({
  ...form, photo_urls: [],
  building: form.building || null, room_number: form.room_number || null,
  floor: form.floor || null, wing: form.wing || null,
})

/** An existing event as form values: only the form's own fields, because the Worker's row has review data too. */
export const eventForm = event => ({
  ...Object.fromEntries(Object.keys(BLANK_EVENT_FORM).map(key => [key, event[key] ?? BLANK_EVENT_FORM[key]])),
  location_id: event.location_id || event.location?.id || BLANK_EVENT_FORM.location_id,
})

/** The body for a changed event. Stored image addresses are not edited here, so they are not sent. */
export const eventChanges = form => {
  const fields = { ...form }
  delete fields.poster_url
  delete fields.photo_urls
  return fields
}

/** Where to PATCH an event. The revision lets the Worker refuse a change made from an outdated copy. */
export const eventChangePath = (event, action = '') =>
  `/api/admin/events/${encodeURIComponent(event.id)}${action && '/' + action}?revision=${event.revision}`

export const byStart = (a, b) => `${a.date}${a.start_time}`.localeCompare(`${b.date}${b.start_time}`)
