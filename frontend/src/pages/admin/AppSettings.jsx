// Super Admin switches that change what every visitor sees. Loaded only when its
// tab is opened, so signing in costs no extra request.
import { useEffect, useState } from 'react'
import { adminFetch } from './adminShared'

export default function AppSettings({ token }) {
  const [enabled, setEnabled] = useState(null)
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState(null)

  useEffect(() => {
    let alive = true
    adminFetch('/api/admin/snapshots/status', 'GET', null, token)
      .then(res => { if (alive) setEnabled(res.schedule_enabled !== false) },
        error => { if (alive) setNote({ error: true, text: error.message }) })
    return () => { alive = false }
  }, [token])

  async function toggle() {
    setSaving(true)
    setNote(null)
    try {
      const res = await adminFetch('/api/admin/schedule/' + (enabled ? 'off' : 'on'), 'PATCH', null, token)
      setEnabled(res.schedule_enabled)
      setNote({ text: 'Saved. Visitors see this after you click Publish public data, then export and deploy the snapshot.' })
    } catch (error) {
      setNote({ error: true, text: error.message })
    } finally { setSaving(false) }
  }

  return (
    <section className="staff-settings" aria-labelledby="app-settings-title">
      <h2 id="app-settings-title">Events schedule</h2>
      <p>
        {enabled === null ? 'Checking the saved setting…'
          : enabled ? 'On. Visitors see the Schedule button, event pages and event answers in Ask Campus.'
            : 'Off. Visitors see no schedule, event pages or event answers. Old event links and QR codes open the map.'}
      </p>
      <button type="button" className="staff-primary" onClick={toggle} disabled={enabled === null || saving}>
        {saving ? 'Saving…' : enabled === false ? 'Turn schedule on' : 'Turn schedule off'}
      </button>
      {note && <p role={note.error ? 'alert' : 'status'}>{note.text}</p>}
    </section>
  )
}
