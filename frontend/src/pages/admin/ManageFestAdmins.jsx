import { useEffect, useState } from 'react'
import { adminFetch } from './adminShared'
import { useAsk } from '../../admin/feedback'

// Unknown actions are shown by their raw name.
const ACTION_LABEL = {
  fest_admin_created: 'Fest Admin created',
  fest_admin_deleted: 'Fest Admin deleted',
  fest_admin_disabled: 'Fest Admin disabled',
  fest_admin_enabled: 'Fest Admin enabled',
  password_reset: 'Password reset',
  fest_submitted: 'Fest schedule submitted',
  fest_approved: 'Fest schedule approved',
  fest_rejected: 'Fest schedule rejected',
  fest_needs_changes: 'Fest schedule sent back for changes',
  fest_updated: 'Fest schedule edited',
  fest_deleted: 'Fest schedule deleted',
  login: 'Signed in',
  publish: 'Published public data',
  menu_upload: 'Menu uploaded',
  menu_delete: 'Menu deleted',
  image_upload: 'Event image uploaded',
  image_delete: 'Event image deleted',
  schedule_on: 'Schedule turned on',
  schedule_off: 'Schedule turned off',
  road_open: 'Road reopened',
  road_close: 'Road closed',
  account_updated: 'Account changed',
  logout: 'Signed out',
}

// Shown once after creating an account or replacing a key. Only a digest is
// stored, so the key cannot be shown again. Copying is best effort: without
// clipboard access the key is still selectable.
function GeneratedCredentialPanel({ username, password, onDismiss }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(password)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* clipboard unavailable, the text is still selectable */ }
  }
  return (
    <div className="staff-note" role="status">
      <p>Save these credentials now. The access key is shown once.</p>
      <p>Username: <strong>{username}</strong></p>
      <p>Access key: <code className="staff-key">{password}</code></p>
      <div className="staff-actions">
        <button type="button" className="staff-button" onClick={copy}>{copied ? 'Copied' : 'Copy key'}</button>
        <button type="button" className="staff-button is-primary" onClick={onDismiss}>I have saved it</button>
      </div>
    </div>
  )
}

export default function ManageFestAdmins({ token, flash }) {
  const [admins, setAdmins] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [newUsername, setNewUsername] = useState('')
  const [creating, setCreating] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [reveal, setReveal] = useState(null)  // {username, password}, shown once
  const [showAudit, setShowAudit] = useState(false)
  const [audit, setAudit] = useState([])
  const [auditLoading, setAuditLoading] = useState(false)
  const [ask, dialog] = useAsk()

  function load() {
    setLoading(true); setError(null)
    adminFetch('/api/admin/fest-admins', 'GET', null, token)
      .then(setAdmins)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }
  useEffect(load, [token])

  function loadAudit() {
    setAuditLoading(true)
    adminFetch('/api/admin/audit-log?limit=100', 'GET', null, token)
      .then(setAudit)
      .catch((e) => flash?.(e.message, true))
      .finally(() => setAuditLoading(false))
  }

  async function createAdmin(event) {
    event.preventDefault()
    const username = newUsername.trim()
    if (!username) { flash?.('Enter a username.', true); return }
    setCreating(true)
    try {
      const res = await adminFetch('/api/admin/fest-admins', 'POST',
        { username }, token)
      flash?.(res.message)
      setNewUsername('')
      if (res.generated_password) setReveal({ username: res.username, password: res.generated_password })
      load()
    } catch (e) { flash?.(e.message, true) }
    finally { setCreating(false) }
  }

  async function toggleDisabled(a) {
    if (!a.disabled) {
      const answer = await ask({
        title: `Disable ${a.username}?`,
        body: 'They will not be able to sign in until you enable the account again.',
        confirm: 'Disable', danger: true,
      })
      if (answer === null) return
    }
    const path = a.disabled ? `/api/admin/fest-admins/${a.id}/enable` : `/api/admin/fest-admins/${a.id}/disable`
    setBusyId(a.id)
    try {
      const res = await adminFetch(path, 'PATCH', null, token)
      flash?.(res.message); load()
    } catch (e) { flash?.(e.message, true) }
    finally { setBusyId(null) }
  }

  async function resetPassword(a) {
    const answer = await ask({
      title: `Replace the access key for ${a.username}?`,
      body: 'Their current sessions end and the old key stops working.',
      confirm: 'Replace key', danger: true,
    })
    if (answer === null) return
    setBusyId(a.id)
    try {
      const res = await adminFetch(`/api/admin/fest-admins/${a.id}/reset-password`, 'POST',
        {}, token)
      flash?.(res.message)
      if (res.generated_password) setReveal({ username: a.username, password: res.generated_password })
    } catch (e) { flash?.(e.message, true) }
    finally { setBusyId(null) }
  }

  async function deleteAdmin(a) {
    const answer = await ask({
      title: `Delete ${a.username}?`,
      body: "Their past submissions stay on the schedule, but are no longer linked to them. This can't be undone.",
      confirm: 'Delete', danger: true,
    })
    if (answer === null) return
    setBusyId(a.id)
    try {
      const res = await adminFetch(`/api/admin/fest-admins/${a.id}`, 'DELETE', null, token)
      flash?.(res.message); load()
    } catch (e) { flash?.(e.message, true) }
    finally { setBusyId(null) }
  }

  return (
    <section className="staff-panel">
      <h2>Fest Admins</h2>
      <p className="staff-lede">Fest Admins can submit and edit only their own events. You approve each one before visitors see it.</p>

      {reveal && (
        <GeneratedCredentialPanel username={reveal.username} password={reveal.password} onDismiss={() => setReveal(null)} />
      )}

      <form className="staff-group" onSubmit={createAdmin}>
        <h3>Add a Fest Admin</h3>
        <label className="staff-field">
          <span>Username</span>
          <input className="staff-input" type="text" placeholder="cse-coordinator" value={newUsername}
            onChange={e => setNewUsername(e.target.value)} />
        </label>
        <div className="staff-actions">
          <button type="submit" className="staff-button is-primary" disabled={creating}>
            {creating ? 'Creating…' : 'Create'}
          </button>
        </div>
      </form>

      {loading && <p className="staff-empty">Loading…</p>}
      {error && <p className="staff-note" role="alert">{error}</p>}
      {!loading && admins.length === 0 && <p className="staff-empty">No Fest Admins yet. Add one above.</p>}

      {admins.map(a => (
        <div key={a.id} className="staff-row">
          <div>
            <strong>{a.username}</strong>{' '}
            <span className="staff-tag" data-tone={a.disabled ? 'stop' : 'ok'}>{a.disabled ? 'Disabled' : 'Active'}</span>
            <p>
              Created by {a.created_by_username || 'unknown'}{a.created_at ? ` on ${new Date(a.created_at).toLocaleDateString()}` : ''}
              {a.last_login_at && <>, last signed in {new Date(a.last_login_at).toLocaleString()}</>}
            </p>
          </div>
          <div className="staff-actions">
            <button type="button" className="staff-button" disabled={busyId === a.id} onClick={() => toggleDisabled(a)}>
              {a.disabled ? 'Enable' : 'Disable'}
            </button>
            <button type="button" className="staff-button" disabled={busyId === a.id} onClick={() => resetPassword(a)}>
              Replace access key
            </button>
            <button type="button" className="staff-button is-danger" disabled={busyId === a.id} onClick={() => deleteAdmin(a)}>
              Delete
            </button>
          </div>
        </div>
      ))}

      <div className="staff-actions">
        <button type="button" className="staff-button" aria-expanded={showAudit}
          onClick={() => { setShowAudit(s => !s); if (!showAudit && audit.length === 0) loadAudit() }}>
          {showAudit ? 'Hide activity log' : 'Show activity log'}
        </button>
      </div>
      {showAudit && (
        <div className="staff-group">
          <h3>Activity log</h3>
          {auditLoading && <p className="staff-empty">Loading…</p>}
          {!auditLoading && audit.length === 0 && <p className="staff-empty">Nothing logged yet.</p>}
          {audit.map(entry => (
            <div key={entry.id} className="staff-row">
              <div>
                <strong>{ACTION_LABEL[entry.action] || entry.action}</strong> by {entry.actor_username}
                {entry.target_id && <>, {entry.target_type} <code>{entry.target_id}</code></>}
                <p>
                  {entry.created_at ? new Date(entry.created_at).toLocaleString() : ''}
                  {entry.details?.reason && <>, reason: {entry.details.reason}</>}
                  {entry.details?.notes && <>, notes: {entry.details.notes}</>}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
      {dialog}
    </section>
  )
}
