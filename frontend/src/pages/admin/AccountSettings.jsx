import { useState } from 'react'
import { adminFetch, TOKEN_STORAGE_KEY } from './adminShared'

export default function AccountSettings({ token, currentUsername, onLogout, flash, onUsernameChanged }) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newUsername, setNewUsername] = useState('')
  const [rotate, setRotate] = useState(false)
  const [newKey, setNewKey] = useState('')
  const [copied, setCopied] = useState(false)
  const [saving, setSaving] = useState(false)
  const [localError, setLocalError] = useState(null)

  async function save(event) {
    event.preventDefault()
    setLocalError(null)
    if (!currentPassword) { setLocalError('Enter your current access key to confirm this change.'); return }
    if (!newUsername.trim() && !rotate) { setLocalError('Enter a new username or request a new access key.'); return }

    setSaving(true)
    try {
      const body = { current_password: currentPassword }
      if (newUsername.trim()) body.new_username = newUsername.trim()
      if (rotate) body.rotate_key = true

      const res = await adminFetch('/api/admin/account', 'PATCH', body, token)
      setCurrentPassword(''); setNewUsername(''); setRotate(false)

      if (res.logout_required) {
        sessionStorage.removeItem(TOKEN_STORAGE_KEY)
        setNewKey(res.generated_password)
      } else {
        flash?.(res.message)
        // The token already issued still carries the old username until the
        // next sign-in, so update the local display directly.
        if (res.username && res.username !== currentUsername) onUsernameChanged?.(res.username)
      }
    } catch (e) { setLocalError(e.message) }
    finally { setSaving(false) }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(newKey)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* clipboard unavailable, the text is still selectable */ }
  }

  // A modal, because opening another section would discard the only copy of the key.
  if (newKey) return (
    <dialog className="staff-dialog" aria-labelledby="new-key-title" onCancel={event => event.preventDefault()}
      ref={element => { if (element && !element.open) element.showModal() }}
      onClose={event => event.currentTarget.showModal()}>
      <h2 id="new-key-title">Save your new access key</h2>
      <p>It is shown once, and the previous key no longer works.</p>
      <code className="staff-key">{newKey}</code>
      <div className="staff-actions">
        <button type="button" className="staff-button" onClick={copy}>{copied ? 'Copied' : 'Copy key'}</button>
        <button type="button" className="staff-button is-primary" onClick={onLogout}>I saved it, sign in again</button>
      </div>
    </dialog>
  )

  return (
    <section className="staff-panel">
      <h2>Account Settings</h2>
      <p className="staff-lede">Signed in as <strong>{currentUsername}</strong>. Replacing the access key ends your existing sessions.</p>

      <form onSubmit={save}>
        {localError && <p className="staff-note" role="alert">{localError}</p>}

        <label className="staff-field">
          <span>Current access key</span>
          <input className="staff-input" type="password" value={currentPassword}
            onChange={e => setCurrentPassword(e.target.value)}
            autoComplete="current-password" placeholder="Required to confirm any change" />
        </label>

        <label className="staff-field">
          <span>New username (optional)</span>
          <input className="staff-input" type="text" value={newUsername}
            onChange={e => setNewUsername(e.target.value)}
            autoComplete="username" placeholder={currentUsername} />
        </label>

        <label className="staff-check">
          <input type="checkbox" checked={rotate} onChange={e => setRotate(e.target.checked)} /> Generate a new access key
        </label>

        <div className="staff-actions">
          <button type="submit" className="staff-button is-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </section>
  )
}
