// The console is built together with this file, so it always names the release visitors have.
import release from '../../public/data/version.json'

const format = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
})
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const when = time => format.format(new Date(time))

/** How far saved changes have travelled: saved here, published, with visitors. */
export default function ReleaseRoute({ savedAt, publication, publishing, onPublish }) {
  const releasedAt = Date.parse(release.generatedAt)
  const published = publication?.at
  const live = savedAt !== null && savedAt <= releasedAt
  // How many stops the latest changes have reached.
  const stage = published ? 2 : live ? 3 : 1
  const state = publication?.updating ? 'Published. The site is updating now.'
    : published ? 'Published. Export and deploy the snapshot to send it to phones.'
    : live ? 'Visitors have everything saved here.'
    : savedAt === null ? 'Publish when your changes are ready.'
    : 'Visitors do not have the latest changes yet.'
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
      {publication && <p className="staff-release-note" role={publication.error ? 'alert' : 'status'}>{publication.text}</p>}
    </div>
  )
}
