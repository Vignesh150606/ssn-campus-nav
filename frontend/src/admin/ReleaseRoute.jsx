import { useEffect, useState } from 'react'
// The console is built together with this file, so it names the release visitors had when it opened.
import openedWith from '../../public/data/version.json'

const format = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
})
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const when = time => format.format(new Date(time))

const CHECK_MS = 10_000
const LATE_MS = 10 * 60_000

/** Watches the live site's static version file until it carries this publication. */
function useSiteUpdate(publication) {
  const [release, setRelease] = useState(openedWith)
  const [lateFor, setLateFor] = useState(null)
  const { at, version } = publication || {}
  const arrived = Boolean(version) && Date.parse(release.generatedAt) >= version
  useEffect(() => {
    if (!version || arrived) return
    const timer = setInterval(async () => {
      if (Date.now() - at > LATE_MS) setLateFor(at)
      try {
        const response = await fetch('/data/version.json', { cache: 'no-store' })
        const next = await response.json()
        if (Date.parse(next.generatedAt) >= version) setRelease(next)
      } catch { /* Offline or mid-deploy: the next check tries again. */ }
    }, CHECK_MS)
    return () => clearInterval(timer)
  }, [at, version, arrived])
  return { release, arrived, late: !arrived && Boolean(at) && lateFor === at }
}

/** How far saved changes have travelled: saved here, published, with visitors. */
export default function ReleaseRoute({ savedAt, publication, publishing, onPublish }) {
  const { release, arrived, late } = useSiteUpdate(publication)
  const releasedAt = Date.parse(release.generatedAt)
  const published = publication?.at
  const live = arrived || (savedAt !== null && savedAt <= releasedAt)
  const updating = Boolean(publication?.version) && !arrived
  // How many stops the latest changes have reached.
  const stage = live ? 3 : published ? 2 : 1
  const state = arrived ? 'Live. Visitors have what you published.'
    : late ? 'The site update has not arrived.'
    : updating ? 'Updating the site…'
    : published ? 'Published. Export and deploy the snapshot to send it to phones.'
    : live ? 'Visitors have everything saved here.'
    : savedAt === null ? 'Publish when your changes are ready.'
    : 'Visitors do not have the latest changes yet.'
  const note = arrived ? 'Update finished. Phones with the app open pick it up within a few minutes.'
    : late ? 'The update probably failed. Visitors still have the previous release and your changes are safe. Publish again. If that fails too, check Deployments in Cloudflare.'
    : updating ? 'This usually takes a few minutes. Keep this page open to see when it is live.'
    : publication?.text
  const stops = [
    ['Saved here', savedAt === null ? 'Time not known' : when(savedAt)],
    ['Published', published ? when(published) : live ? 'Included' : 'Not in this session'],
    ['With visitors', `${live ? 'Release of' : 'Still the'} ${day.format(releasedAt)}${live ? '' : ' release'}${release.allowEmpty ? ', no events' : ''}`],
  ]
  return (
    <div className="staff-release">
      <p className="staff-release-state">{state}</p>
      <ol className="staff-route" aria-label="Where your changes are">
        {stops.map(([name, detail], index) => (
          <li key={name} className={`${index < stage ? 'is-reached' : ''} ${index < stage - 1 ? 'is-passed' : ''}`}>
            <strong>{name}</strong><span>{detail}</span>
          </li>
        ))}
      </ol>
      <button type="button" className="staff-publish" disabled={publishing} onClick={onPublish}>
        {publishing ? 'Publishing…' : 'Publish public data'}
      </button>
      {note && <p className="staff-release-note" role={publication.error || late ? 'alert' : 'status'}>{note}</p>}
    </div>
  )
}
