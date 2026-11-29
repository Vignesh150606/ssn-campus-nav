/**
 * AccountSettings.jsx — production audit Part 8.
 *
 * Lazy-loaded from AdminDashboard.jsx. Backend endpoint (PATCH
 * /api/admin/account) works for either role, but only the Super Admin
 * dashboard has a tab for this — see main.py's endpoint docstring.
 */
import { useState } from 'react'
import { adminFetch, TOKEN_STORAGE_KEY, inputStyle, pill } from './adminShared'

export default function AccountSettings({ token, currentUsername, onLogout, flash, onUsernameChanged }) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newUsername, setNewUsername] = useState('')
  const [rotate, setRotate] = useState(false)
  const [newKey, setNewKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [localError, setLocalError] = useState(null)

  async function save() {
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
        // Username-only change — no logout, but the JWT already issued
        // still has the OLD username baked in until next login. Update
        // local UI state directly so it doesn't look stale in the
        // meantime (the backend is the actual source of truth either way).
        if (res.username && res.username !== currentUsername) onUsernameChanged?.(res.username)
      }
    } catch (e) { setLocalError(e.message) }
    finally { setSaving(false) }
  }

  if (newKey) return (
    <div style={{ padding: 16, maxWidth: 460 }}>
      <p>Save your new access key now. It is shown once, and the previous key has been revoked.</p>
      <p><code style={{ userSelect: 'all', overflowWrap: 'anywhere' }}>{newKey}</code></p>
      <button onClick={onLogout}>Sign in again</button>
    </div>
  )

  return (
    <div style={{flex:1,overflowY:'auto',padding:'16px',maxWidth:460}}>
      <div style={{fontFamily:'var(--font-display)',fontWeight:700,fontSize:'1.05rem',marginBottom:6,color:'var(--ink)'}}>
        Account Settings
      </div>
      <div style={{fontSize:'0.8rem',color:'var(--muted)',marginBottom:18}}>
        Signed in as <strong>{currentUsername}</strong>. Replacing the access key ends your existing sessions.
      </div>

      {localError && <div style={{color:'#D7263D',fontSize:'0.85rem',marginBottom:12}}>{localError}</div>}

      <div style={{marginBottom:16}}>
        <label style={{fontSize:'0.75rem',fontWeight:600,textTransform:'uppercase',letterSpacing:'0.06em',color:'var(--muted)',display:'block',marginBottom:4}}>
          Current access key *
        </label>
        <input type="password" value={currentPassword} onChange={e=>setCurrentPassword(e.target.value)}
          autoComplete="current-password" style={inputStyle} placeholder="Required to confirm any change" />
      </div>

      <div style={{borderTop:'1px solid var(--line)',paddingTop:16,marginBottom:16}}>
        <label style={{fontSize:'0.75rem',fontWeight:600,textTransform:'uppercase',letterSpacing:'0.06em',color:'var(--muted)',display:'block',marginBottom:4}}>
          New username (optional)
        </label>
        <input type="text" value={newUsername} onChange={e=>setNewUsername(e.target.value)}
          autoComplete="username" style={inputStyle} placeholder={currentUsername} />
      </div>

      <div style={{borderTop:'1px solid var(--line)',paddingTop:16,marginBottom:20}}>
        <label><input type="checkbox" checked={rotate} onChange={e=>setRotate(e.target.checked)} /> Generate a new access key</label>
      </div>

      <button onClick={save} disabled={saving}
        style={{...pill,background:'var(--brand)',color:'#fff',padding:'11px 26px',fontSize:'0.88rem'}}>
        {saving ? 'Saving…' : 'Save changes'}
      </button>
    </div>
  )
}
