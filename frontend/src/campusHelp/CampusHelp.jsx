import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useLocationContext } from '../context/LocationContext'
import { useOnlineStatus } from '../offline/useOnlineStatus'
import { getSavedCampusContent, isScheduleOff } from '../data/dataClient'
import { routeFromCoordsSync, routeToLocationSync } from '../routing/clientRouting'
import basemap from '../map/campusBasemap.json'
import { answerCampusQuestion, campusEventStatus } from './answers'
import { instinctsArchive } from '../data/instinctsArchive'
import { useScheduleOff } from '../hooks/useScheduleOff'
import VenueMenuCard from '../components/VenueMenuCard'
import './campusHelp.css'

const STORAGE_KEY = 'ssn-campus-help-v1'
const REPORT_FORM_URL = ''
const topics = [
  ['pin', 'Find a place', 'Find a place'],
  ['food', 'Food and menus', 'Food and menus'],
  ['water', 'Restrooms and water', 'Restroom and water'],
  ['calendar', 'Fest events', 'Events today'],
  ['medical', 'Medical help', 'Medical help'],
]
if (REPORT_FORM_URL) topics.push(['flag', 'Report a problem', 'Report a problem'])
const exampleQuestions = ['Where is the library?', 'How far is Main Auditorium?']
const timestamp = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
const eventDate = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })
const dateAtCampus = (date, time) => new Date(date + 'T' + time + ':00+05:30')

const icons = {
  pin: <><path d="M19 9c0 5-7 11-7 11S5 14 5 9a7 7 0 0 1 14 0Z" /><circle cx="12" cy="9" r="2.5" /></>,
  food: <><path d="M5 3v6a3 3 0 0 0 6 0V3M8 3v18m11 0V3c-3 1-4 5-4 10h4" /></>,
  water: <path d="M12 3C9 7 5 11 5 15a7 7 0 0 0 14 0c0-4-4-8-7-12Z" />,
  calendar: <><rect x="4" y="6" width="16" height="14" rx="2" /><path d="M4 10h16M8 4v4m8-4v4" /></>,
  medical: <><rect x="4" y="6" width="16" height="14" rx="2" /><path d="M9 6V4h6v2m-3 4v6m-3-3h6" /></>,
  flag: <path d="M5 21V4c5-3 9 3 14 0v11c-5 3-9-3-14 0" />,
  send: <path d="M12 20V5m-6 6 6-6 6 6" />,
  back: <path d="m14 6-6 6 6 6" />,
}

function Icon({ name }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>
}

function readTurns() {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '[]')
    return Array.isArray(value) ? value.filter(turn => typeof turn?.question === 'string' && typeof turn?.answer?.text === 'string').slice(-20) : []
  } catch { return [] }
}

function saveTurns(turns) {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(turns)) } catch { /* Chat remains available in memory. */ }
}

function directions(id) {
  return '/location/' + encodeURIComponent(id)
}

function dateLabel(card) {
  if (!card.date) return 'Date to be announced'
  const date = dateAtCampus(card.date, '12:00')
  if (!Number.isFinite(date.getTime())) return card.date
  const time = card.start ? card.start + (card.end ? '–' + card.end : '') : ''
  return [eventDate.format(date), time].filter(Boolean).join(' · ')
}

function AnswerCard({ card, now }) {
  if (card.type === 'event') {
    const status = card.status === 'Archive' ? 'Archive' : campusEventStatus(card.date, card.start, card.end, now)
    return (
      <article className="campus-help-card">
        <div className="campus-help-card-title"><h3>{card.name}</h3><span className="campus-help-status" data-status={status}>{status}</span></div>
        <p>{[dateLabel(card), card.venueName].filter(Boolean).join(' · ')}</p>
        <div className="campus-help-card-actions">
          <Link to={'/event/' + encodeURIComponent(card.id)}>Details<span className="campus-help-sr"> for {card.name}</span></Link>
          {card.venueId && <Link className="campus-help-primary" to={directions(card.venueId)}>Directions<span className="campus-help-sr"> to {card.venueName}</span></Link>}
        </div>
      </article>
    )
  }
  const info = [
    card.category,
    card.facilities.includes('restroom') ? 'Restroom' : '',
    card.facilities.includes('water_station') ? 'Drinking water' : '',
  ].filter(Boolean)
  const distance = card.distance == null ? '' : card.distance >= 1000 ? (card.distance / 1000).toFixed(1) + ' km' : Math.round(card.distance) + ' m'
  return (
    <article className="campus-help-card">
      <div className="campus-help-card-title"><h3>{card.name}</h3><Icon name="pin" /></div>
      {!!info.length && <p>{info.join(' · ')}</p>}
      {distance && <p>{distance}{card.eta != null && ' · about ' + Math.max(1, Math.round(card.eta)) + ' min walk'} from {card.fromName}</p>}
      <div className="campus-help-card-actions">
        <Link className="campus-help-primary" to={directions(card.id)}>Navigate<span className="campus-help-sr"> to {card.name}</span></Link>
        <Link to={directions(card.id) + '?view=map'}>View on map<span className="campus-help-sr"> for {card.name}</span></Link>
      </div>
    </article>
  )
}

export default function CampusHelp() {
  const { state } = useLocation()
  const navigate = useNavigate()
  const { position, accuracy } = useLocationContext()
  const { online } = useOnlineStatus()
  const [question, setQuestion] = useState(() => typeof state?.question === 'string' ? state.question.slice(0, 180) : '')
  const [turns, setTurns] = useState(readTurns)
  const [pending, setPending] = useState(false)
  const [savedAt, setSavedAt] = useState(0)
  const [now, setNow] = useState(() => new Date())
  const hasEventCards = turns.some(turn => turn.answer.cards?.some(card => card.type === 'event'))
  const busy = useRef(false)
  const shell = useRef(null)
  const log = useRef(null)
  const latestTurn = useRef(null)

  useLayoutEffect(() => {
    const scroller = log.current
    if (!scroller || !latestTurn.current) return
    scroller.scrollTop += latestTurn.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8
  }, [turns])

  useEffect(() => {
    if (!hasEventCards) return
    let timer
    const update = () => {
      clearTimeout(timer)
      if (document.hidden) return
      const current = new Date()
      setNow(current)
      timer = setTimeout(update, 60_000 - current.getTime() % 60_000)
    }
    // Start at the next minute boundary. On return to the tab, update immediately.
    timer = setTimeout(update, 60_000 - Date.now() % 60_000)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [hasEventCards])

  useEffect(() => {
    let active = true
    getSavedCampusContent().then(data => { if (active) setSavedAt(data.savedAt) }).catch(() => {})
    return () => { active = false }
  }, [])

  useEffect(() => {
    const viewport = window.visualViewport
    const node = shell.current
    if (!viewport || !node) return
    const sizeForKeyboard = () => {
      const bottom = viewport.offsetTop + viewport.height
      node.style.setProperty('--help-visible-height', Math.max(0, bottom - node.getBoundingClientRect().top) + 'px')
    }
    sizeForKeyboard()
    viewport.addEventListener('resize', sizeForKeyboard)
    viewport.addEventListener('scroll', sizeForKeyboard)
    return () => {
      viewport.removeEventListener('resize', sizeForKeyboard)
      viewport.removeEventListener('scroll', sizeForKeyboard)
    }
  }, [])

  const scheduleOff = useScheduleOff()

  async function ask(raw) {
    const text = raw.trim().slice(0, 180)
    if (!text || busy.current) return
    busy.current = true
    setQuestion('')
    setPending(true)
    let answer
    try {
      const data = await getSavedCampusContent()
      setSavedAt(data.savedAt)
      answer = answerCampusQuestion(text, {
        ...data, ...(isScheduleOff() ? { schedule: [], archive: [], eventsOff: true } : { archive: instinctsArchive }),
        context: turns.at(-1)?.answer.context, bounds: basemap.bounds,
        position: Number.isFinite(accuracy) && accuracy <= 150 ? position : null,
        route: (from, destination) => from.id ? routeToLocationSync(from.id, destination)
          : routeFromCoordsSync(from.lat, from.lng, destination, accuracy),
      })
    } catch {
      answer = { text: 'Saved campus data is unavailable. Try opening the map once you’re online.' }
    }
    const next = [...turns, { question: text, answer }].slice(-20)
    setNow(new Date())
    saveTurns(next)
    setTurns(next)
    setPending(false)
    busy.current = false
  }

  const latest = turns.at(-1)?.answer
  const followUps = latest?.chips?.filter(chip => (REPORT_FORM_URL || chip !== 'Report a problem') && !(scheduleOff && /event/i.test(chip)))
  return (
    <section className="campus-help" ref={shell} aria-labelledby="campus-help-title">
      <header className="campus-help-heading">
        <Link to="/" replace aria-label="Back to map" onClick={event => {
          if (!state?.fromMap || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          navigate(-1)
        }}><Icon name="back" /></Link>
        <h1 id="campus-help-title">Ask Campus</h1>
        {turns.length > 0 && <button type="button" disabled={pending} onClick={() => { saveTurns([]); setTurns([]) }}>Clear chat</button>}
      </header>
      {online === false && <p className="campus-help-offline" role="status">
        {savedAt ? 'Offline · saved data from ' + timestamp.format(savedAt) : 'Offline · using saved campus data'}
      </p>}
      <div className="campus-help-log" role="log" aria-label="Campus conversation" aria-live="polite" ref={log}>
        {turns.length === 0 && !pending && (
          <>
            <p className="campus-help-welcome">What are you looking for on campus?</p>
            <div className="campus-help-topics" aria-label="Campus topics">
              {topics.filter(([icon]) => !(scheduleOff && icon === 'calendar')).map(([icon, label, prompt]) => (
                <button key={label} type="button" onClick={() => ask(prompt)}><Icon name={icon} /><span>{label}</span></button>
              ))}
            </div>
            <div className="campus-help-chips" aria-label="Example questions">
              {exampleQuestions.map(example => <button key={example} type="button" onClick={() => ask(example)}>{example}</button>)}
            </div>
            <p className="campus-help-privacy"><a href="/privacy.html">Privacy</a></p>
          </>
        )}
        {turns.map(({ question: asked, answer }, index) => (
          <div className="campus-help-turn" key={index} ref={index === turns.length - 1 ? latestTurn : null}>
            <p className="campus-help-question">{asked}</p>
            <div className="campus-help-answer">
              <p>{answer.text}</p>
              {answer.menuPhoto && <VenueMenuCard venueId={answer.venueId} showEmpty />}
              {!!answer.cards?.length && <div className="campus-help-cards">{answer.cards.map(card => <AnswerCard key={card.type + card.id} card={card} now={now} />)}</div>}
              {answer.kind === 'events' && <Link className="campus-help-schedule" to="/events">
                {answer.extraCount > 0 ? 'See ' + answer.extraCount + ' more in the schedule' : 'Open fest schedule'}
              </Link>}
              {answer.kind === 'report' && REPORT_FORM_URL && <a className="campus-help-schedule" href={REPORT_FORM_URL}>Open report form</a>}
            </div>
          </div>
        ))}
        {pending && <p className="campus-help-pending">Looking up saved campus data…</p>}
        {!pending && !!followUps?.length && <div className="campus-help-chips" aria-label="Follow-up questions">
          {followUps.map(chip => <button key={chip} type="button" onClick={() => ask(chip)}>{chip}</button>)}
        </div>}
      </div>
      <form className="campus-help-form" onSubmit={event => { event.preventDefault(); ask(question) }}>
        <input aria-label="Ask a campus question" placeholder="Ask a campus question" value={question}
          onChange={event => setQuestion(event.target.value)} maxLength={180} enterKeyHint="send" />
        <button type="submit" aria-label="Send" disabled={pending || !question.trim()}><Icon name="send" /></button>
      </form>
    </section>
  )
}
