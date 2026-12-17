import { displayLocationName, CATEGORY_META } from '../constants.js'
import { haversine } from '../utils/geo.js'
import { campusDay } from '../utils/campusDate.js'
import { formatEventDate, formatEventTime } from '../utils/eventDateTime.js'
import { foodMenus } from '../data/foodMenus.js'
import { findPlaces, hasPhrase, mentionedPlaces, normalize, placeQuery } from './entities.js'

const campusTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })
const DEFAULT_CHIPS = ['Find the library', 'Nearest restroom', 'Events today']
const reportText = 'The report form is not available yet.'
const missingContent = /\b(?:wi fi|wifi|atm|bank|xerox|printouts?|stationery|bus|exam cell|gym|biotech|lost and found|security|wheelchair|accessible|contact|phone number|fest rules|register|registration|who is the principal)\b/
const isFood = place => place && ['food', 'dining'].includes(place.category)
const calendar = (now, offset) => campusDay(new Date(now.getTime() + offset * 86_400_000))
const hhmm = value => value?.slice(0, 5) || ''
const when = event => event.date + ' ' + hhmm(event.start_time)
const normalizeEvents = value => normalize(value).replace(/\b(workshops|competitions|talks|concerts)\b/g, word => word.slice(0, -1))
const knownTypes = /\b(?:dance|technical|cultural|workshops?|competitions?|talks?|concerts?|robotics|music|sports)\b/
const roadWords = /\b(?:roads?|paths?|walkways?|closures?)\b/
const months = 'january february march april may june july august september october november december'.split(' ')
const namedDate = new RegExp('\\bon (\\d{1,2})(?:st|nd|rd|th)? (' + months.join('|') + ')(?: (\\d{4}))?\\b')

function eventDate(match, today) {
  const [, day, month, explicitYear] = match
  const prefix = String(months.indexOf(month) + 1).padStart(2, '0') + '-' + day.padStart(2, '0')
  const thisYear = today.slice(0, 4)
  const year = explicitYear || (prefix < today.slice(5) ? String(Number(thisYear) + 1) : thisYear)
  const date = `${year}-${prefix}`
  const check = new Date(date + 'T00:00:00Z')
  return Number.isFinite(check.getTime()) && check.toISOString().slice(0, 10) === date ? date : null
}

export function campusEventStatus(date, start, end, now = new Date()) {
  const today = campusDay(now)
  if (date < today) return 'Ended'
  if (date > today) return date === calendar(now, 1) ? 'Next' : 'Upcoming'
  const clock = campusTime.format(now)
  if (end && end <= clock) return 'Ended'
  return start && start <= clock ? 'Now' : 'Next'
}

function reply(kind, text, options = {}) {
  return { kind, text, chips: DEFAULT_CHIPS, context: {}, ...options }
}

const archiveLabel = now => `Instincts '26 (March 2026${campusDay(now).startsWith('2027-') ? ', last year' : ''})`
const foodName = value => normalize(value).replace(/\s+food court$/, '')

export function answerCampusQuestion(input, {
  places = [], schedule, archive = [], eventsOff = false, menuPhotos = foodMenus, position, bounds,
  closures, route, previousVenueId, context = {}, now = new Date(),
} = {}) {
  const query = normalize(input)
  const target = placeQuery(query)
  const today = calendar(now, 0)
  const clock = campusTime.format(now)
  const get = id => places.find(place => place.id === id)
  const gate = get('main-gate')
  const previous = get(context.venueId || previousVenueId)
  const [south, west, north, east] = bounds || []
  const gps = position && position.lat >= south && position.lat <= north && position.lng >= west && position.lng <= east
    ? { lat: position.lat, lng: position.lng } : null
  const offCampus = position && !gps
  const closest = (candidates, from) => from ? candidates
    .filter(place => Number.isFinite(place.lat) && Number.isFinite(place.lng))
    .map(place => ({ place, dist: haversine(from.lat, from.lng, place.lat, place.lng) }))
    .sort((a, b) => a.dist - b.dist).map(item => item.place) : candidates
  const names = candidates => candidates.map(displayLocationName).join(', ')
  const placeCard = (place, from = gps || gate) => {
    let trip
    if (from && from.id !== place.id) {
      try { trip = route?.(from, place.id) } catch { /* No route available with the saved graph. */ }
    }
    if (trip?.blocked) trip = undefined
    return {
      type: 'place', id: place.id, name: displayLocationName(place),
      category: CATEGORY_META[place.category]?.label || (isFood(place) ? 'Food & dining' : ''),
      facilities: place.facilities || [], distance: trip?.distance_m, eta: trip?.eta_minutes,
      fromName: from && (from.id ? displayLocationName(from) : 'your location'),
    }
  }
  const placesReply = (kind, text, candidates, from) => {
    const venueId = candidates.length === 1 ? candidates[0].id : undefined
    const cards = candidates.slice(0, 4).map(place => placeCard(place, from))
    return reply(kind, text, {
      cards, venueId, originId: from?.id || (cards.length && gps ? 'gps' : undefined),
      links: cards.map(card => ({ label: 'Directions to ' + card.name, to: '/location/' + card.id })),
      context: { venueId }, chips: venueId ? ['How do I get there?', 'Events here', 'Nearest water', ...(isFood(candidates[0]) ? ['Menu photo'] : [])] : DEFAULT_CHIPS,
    })
  }
  const venueReply = candidates => placesReply('place', candidates.length === 1
    ? candidates[0].description || displayLocationName(candidates[0]) + ' is on the campus map.'
    : 'Which place did you mean?', candidates)
  const eventStatus = event => campusEventStatus(event.date, hhmm(event.start_time), hhmm(event.end_time), now)
  const archivedIds = new Set(archive.map(event => event.id))
  const eventCards = list => list.slice(0, 4).map(event => {
    const venueId = event.location_id || event.location?.id
    const venue = get(venueId)
    return {
      type: 'event', id: event.id, name: event.name, venueId: venue?.id,
      venueName: event.venue || (venue && displayLocationName(venue)) || event.location?.name,
      date: event.date, start: hhmm(event.start_time), end: hhmm(event.end_time),
      status: archivedIds.has(event.id) ? 'Archive' : eventStatus(event),
    }
  })
  const calendarLink = { label: 'Open fest schedule', to: '/events' }
  const eventReply = (kind, text, list, more = 0) => {
    if (eventsOff) return reply('help', 'This campus app has no events schedule. Ask me for directions, food, restrooms or road closures.', { chips: ['Find the library', 'Nearest restroom'] })
    const cards = eventCards(list)
    const venueId = kind === 'event' ? cards[0]?.venueId : undefined
    const venue = get(venueId)
    const [card] = cards
    if (kind === 'event' && card) {
      const times = [formatEventTime(card.start), formatEventTime(card.end)].filter(Boolean).join(' – ')
      const details = [formatEventDate(card.date), times || 'Time to be announced', card.venueName || 'Venue to be announced'].join(' · ')
      text += ' ' + details + '.'
    }
    if (list.some(event => archivedIds.has(event.id))) text += ' Archive entries are from ' + archiveLabel(now) + '.'
    return reply(kind, text, {
      cards, extraCount: more,
      context: { venueId, eventId: list.length === 1 ? cards[0]?.id : undefined }, venueId,
      links: [...cards.map(card => ({ label: card.name, to: '/event/' + card.id })),
        ...(venue ? [{ label: 'Directions to ' + displayLocationName(venue), to: '/location/' + venue.id }] : []), calendarLink],
      chips: ['Events today', 'Events now', 'Next event'],
    })
  }

  const medicalReply = () => {
    const clinic = get('medical-center')
    return placesReply('medical', 'The campus map lists the Medical Center for first aid. If you need urgent help, alert someone nearby now.', clinic ? [clinic] : [])
  }
  if (/^(?:fire|fire emergency|there is (?:a )?fire)$|\b(?:on fire|fire broke out)\b/.test(query)) {
    return reply('emergency', 'Move to a safe place and call emergency services at 112. Alert people nearby if you can do so safely.')
  }
  if (/\b(?:head ?aches?|emergency|first aid|feel sick|feel ill|injured|hurt|mayakkam|accident|fainted|bleeding|need (?:a )?doctor|ambulance|unwell|udambu seri illa)\b/.test(query)) return medicalReply()
  if (!query && /[\u0B80-\u0BFF]/u.test(input)) return reply('unknown', 'Try typing the place or event name using the English alphabet.')
  if (query === 'report' || /\b(?:report (?:a |an )?(?:problem|issue)|feedback)\b/.test(query)) return reply('report', reportText)
  if (/\b(?:offline|without internet|no internet)\b/.test(query)) {
    return reply('help', 'Open Campus Navigator online once to save campus data. The map, walking routes, and campus help can then use that saved data offline. Menu photos are saved when viewed.')
  }
  if (/^(?:(?:hi+|hey|hello)(?: there)?|vanakkam|good morning|good afternoon|good evening|(?:thanks|thank you)(?: so much| very much| a lot)?|nandri|ok|okay|bye)$/.test(query)) {
    const text = /thanks|thank you|nandri/.test(query) ? 'You’re welcome.' : query === 'bye' ? 'See you around campus!' : 'Hi! What are you looking for?'
    return reply('social', text)
  }
  if (query === 'find a place') {
    const picks = ['main-gate', 'central-library', 'tcs-auditorium', 'cse-block'].map(get).filter(Boolean)
    return placesReply('place', 'Choose a campus place, or type the name of a destination.', picks)
  }
  if (/^(?:help|what can you do|who made you)$/.test(query)) {
    return reply('help', 'Ask me for directions, food, restrooms' + (eventsOff ? ' or road closures.' : ', road closures or the fest schedule.'))
  }
  if (/\bwhere am i\b/.test(query)) {
    if (!gps) return reply('position', offCampus ? 'Your location appears to be off campus.' : 'I don’t have your location. Turn on location on the map to see where you are.')
    const near = closest(places, gps).slice(0, 1)
    return placesReply('position', near.length ? 'Your location is near ' + names(near) + '.' : 'Your location is inside the campus map.', near, gps)
  }
  if (query === 'where is it' || /^(?:(?:how do i (?:get|go)|can you take me|directions|go|navigate)(?: to)? )?(?:there|that place)$/.test(query)) {
    return previous ? venueReply([previous]) : reply('unknown', 'Which campus place do you want directions to?')
  }
  const mentions = mentionedPlaces(places, query)
  const wantsMenu = /\bmenus?\b/.test(query)
  const asksHours = /\b(?:hours|timings?|open|closed|close)\b/.test(query.replace(/\bopen air theat(?:re|er)\b/g, 'venue'))
  if (!wantsMenu && (/\b(?:opening hours|college timings)\b/.test(query) ||
      ((mentions.length || /\b(?:canteen|food court)\b/.test(query)) && !roadWords.test(query) &&
        !hasPhrase(query, 'near') && /\b(?:closed|close|opens?|timings?|hours)\b/.test(query.replace(/\bopen air theat(?:re|er)\b/g, 'venue'))))) {
    return reply('unavailable', 'The app does not have verified opening hours. Ask about road closures for saved road status.')
  }
  if ((!wantsMenu || roadWords.test(query)) && /\b(?:closures?|closed|blocked)\b/.test(query)) {
    const closed = closures?.filter(segment => segment.closed) || []
    const text = !closures ? 'No road status is saved on this device yet.' : closed.length
      ? 'Saved road closures: ' + closed.map(segment => segment.name).filter(Boolean).join(', ') + '. Directions use the saved road status.'
      : 'There are no closures in the saved road status.'
    return reply('closures', text, { chips: ['Find the library', 'Directions to Main Gate'] })
  }

  const listed = schedule || []
  const allEvents = [...listed, ...archive.map(event => ({ fest: 'Instincts', ...event }))]
  if (/^(?:when|what time) (?:is|does) (?:it|that event)(?: start)?$/.test(query)) {
    const event = allEvents.find(item => item.id === context.eventId)
    if (event) return eventReply('event', hhmm(event.start_time) ? event.name + ' starts at ' + hhmm(event.start_time) + ' campus time.' : 'A start time is unavailable in the saved schedule.', [event])
    return eventReply('events', 'Which event do you want the time for?', [])
  }
  const namedEvents = allEvents.filter(event => {
    const name = normalize(event.name)
    return name.length >= 3 && hasPhrase(query, name)
  })
  const asksForLiveEvent = /\b(?:today|now|next|tomorrow|tonight|this evening)\b/.test(query)
  const exactEvents = asksForLiveEvent ? namedEvents.filter(event => !archivedIds.has(event.id)) : namedEvents
  if (namedEvents.length && !exactEvents.length) return eventReply('events', 'There is no matching live event in the saved schedule.', [])
  if (exactEvents.length === 1) {
    const [event] = exactEvents
    return eventReply('event', event.name + ' is listed in the saved schedule.', exactEvents)
  }
  if (exactEvents.length > 1) return eventReply('events', 'I found several events with those names.', exactEvents, Math.max(0, exactEvents.length - 4))
  if (/^\S+(?: \S+)* workshop$/.test(query)) {
    const matches = listed.filter(event => eventStatus(event) !== 'Ended' && hasPhrase(normalize(event.name), query))
    if (matches.length === 1) return eventReply('event', matches[0].name + ' is listed in the saved schedule.', matches)
    if (matches.length > 1) return eventReply('events', 'I found several matching events.', matches, Math.max(0, matches.length - 4))
  }
  if (/\b(?:medical|dispensary|hospital)\b/.test(query)) return medicalReply()
  if (missingContent.test(query) || /\b(?:lost my|left my)\b/.test(query)) {
    return reply('unavailable', 'I don’t have verified campus information for that yet.', { chips: ['Find a place', 'Report a problem'] })
  }

  const eventListQuery = /\b(?:events?|schedule|invente|instincts|what is happening|what is on|workshops?|competitions?|talks?|concerts?)\b/.test(query)
  const abbreviatedEvents = !eventListQuery && !mentions.length && query.length >= 4 && listed.filter(event =>
    eventStatus(event) !== 'Ended' && normalize(event.name).split(' ').some((word, index, words) =>
      words.slice(index).join(' ').startsWith(query) && (word.startsWith(query) || query.includes(' '))),
  )
  if (abbreviatedEvents?.length === 1) {
    return eventReply('event', abbreviatedEvents[0].name + ' is listed in the saved schedule.', abbreviatedEvents)
  }
  if (abbreviatedEvents?.length > 1) return eventReply('events', 'I found several matching events.', abbreviatedEvents, Math.max(0, abbreviatedEvents.length - 4))
  const foodNames = places.filter(isFood)
  const answeringMenu = context.pending === 'menu' && target === query
  const menuVenue = mentions.find(isFood) || ((wantsMenu || answeringMenu) && foodNames.find(place => hasPhrase(query, foodName(place.name)))) ||
    (answeringMenu && findPlaces(foodNames, target)[0]) ||
    (wantsMenu && isFood(previous) ? previous : null)
  if (wantsMenu || (answeringMenu && menuVenue)) {
    if (!menuVenue || /food and menus/.test(query)) return reply('menu', 'Which canteen or food court menu would you like?', {
      context: { pending: 'menu' }, chips: ['Main Canteen', 'Aswins Food Court', 'Snow Cube'],
    })
    const menuPhoto = menuPhotos[menuVenue.id]
    const note = asksHours ? 'The app does not have verified opening hours. ' : ''
    const dated = /\b(?:today|tomorrow|yesterday|next week)\b/.test(query) ? 'The app has dated photos of menus. ' : ''
    const result = placesReply('menu', note + dated + (menuPhoto ? 'Menu photo from ' + formatEventDate(menuPhoto.date) + '.' : 'No menu photo has been added.'), [menuVenue])
    return menuPhoto ? { ...result, menuPhoto } : result
  }

  if (eventListQuery) {
    const eventQuery = query.replace(/\bin (?:the )?(?:fest )?schedule\b/g, 'schedule')
    const fest = query.match(/\b(invente|instincts)\b/)?.[1]
    const nearby = hasPhrase(query, 'near me')
    if (nearby && !gps) return eventReply('events', 'Turn on location on the campus map to see which events are near you.', [])
    const dateMatch = eventQuery.match(namedDate)
    const requestedDate = dateMatch && eventDate(dateMatch, today)
    if (dateMatch && !requestedDate) return eventReply('events', 'Please enter a valid date for the schedule.', [])
    const time = eventQuery.match(/\b(at|after) (1[0-2]|0?[1-9])(?: ([0-5]\d))?\s*([ap]m)\b/)
    const clockTime = time && String(Number(time[2]) % 12 + (time[4] === 'pm' ? 12 : 0)).padStart(2, '0') + ':' + (time[3] || '00')
    const atTime = time?.[1] === 'at' ? clockTime : null
    const afterTime = time?.[1] === 'after' ? clockTime : null
    const venueQuery = eventQuery.replace(/\bin (?:invente|instincts)\b|\bnear me\b/g, '')
      .replace(dateMatch?.[0] || /^$/, '').replace(time?.[0] || /^$/, '')
    const venueFilter = venueQuery.match(/\b(?:at|in|near) (.+)$/)?.[1]
    const venueIds = venueFilter ? findPlaces(places, placeQuery(venueFilter.replace(/\b(?:today|tomorrow|now)\b/g, '').trim())).map(place => place.id)
      : hasPhrase(query, 'events here') ? (previous ? [previous.id] : []) : null
    if (venueIds?.length === 0) return eventReply('events', 'Which venue should I check for events?', [])
    const day = requestedDate || (/\btomorrow\b/.test(query) ? calendar(now, 1) : /\byesterday\b/.test(query) ? calendar(now, -1)
      : clockTime || /\b(today|now|tonight|this evening)\b/.test(query) ? today : null)
    const next = /\bnext\b/.test(query)
    const evening = /\b(?:tonight|this evening)\b/.test(query)
    // Terms before/after "events" (including words such as dance and technical)
    // must occur in public text. Qualifiers like venue and date are separate.
    const filterText = venueQuery.replace(/\b(?:at|in|near) .+$/, '')
      .replace(/\b(?:what is happening|what events are on|what is on|what are the|are there any|fest schedule|this evening|can you|list|all|when|enna|enga|irukku|iruku|show|me|the|any|which|what|on|are|events?|schedule|invente|instincts|today|tomorrow|yesterday|now|next|tonight|here|upcoming|fest|is|happening)\b/g, ' ')
      .trim().split(/\s+/).filter(Boolean)
    const terms = normalizeEvents(filterText.join(' ')).split(' ').filter(Boolean)
    const keywords = terms.length > 1 ? terms.filter(term => term !== 'competition') : terms
    const includeArchive = !nearby && !next && !evening && (!day || Boolean(requestedDate && requestedDate < today)) &&
      (fest === 'instincts' || (!fest && Boolean(venueIds)) || Boolean(requestedDate))
    if (!schedule && !includeArchive) return eventReply('events', 'The fest schedule hasn’t been saved on this device yet.', [])
    if (knownTypes.test(query) && terms.length === 0 && !venueFilter) return eventReply('events', 'Try a category or an event name from the schedule.', [])
    const matches = (includeArchive ? allEvents : listed).filter(event =>
      (!day || event.date === day) && (!venueIds || venueIds.includes(event.location_id || event.location?.id)) &&
      (!fest || normalize(event.fest) === fest) &&
      (archivedIds.has(event.id) || day && day < today || eventStatus(event) !== 'Ended') &&
      (!hasPhrase(query, 'now') || eventStatus(event) === 'Now') &&
      (!evening || hhmm(event.start_time) >= '17:00') &&
      (!atTime || hhmm(event.start_time) === atTime || (hhmm(event.start_time) < atTime && hhmm(event.end_time) > atTime)) &&
      (!afterTime || hhmm(event.start_time) > afterTime) &&
      (!next || when(event) > today + ' ' + clock) &&
      keywords.every(term => hasPhrase(normalizeEvents([event.name, event.category, event.department, event.description].filter(Boolean).join(' ')), term)),
    ).sort((a, b) => Number(archivedIds.has(a.id)) - Number(archivedIds.has(b.id)) || when(a).localeCompare(when(b)))
    if (next && matches.length) return eventReply('events', 'The next matching event is:', matches.slice(0, 1))
    if (nearby && matches.length) {
      const ordered = closest(places, gps).map(place => place.id)
      const rank = event => {
        const index = ordered.indexOf(event.location_id || event.location?.id)
        return index < 0 ? ordered.length : index
      }
      return eventReply('events', 'Saved events ordered by how close their venues are to you:', matches.sort((a, b) => rank(a) - rank(b)), Math.max(0, matches.length - 4))
    }
    return eventReply('events', matches.length ? 'From the saved fest schedule:' : 'I couldn’t find a matching event in the saved schedule.', matches, Math.max(0, matches.length - 4))
  }

  const restrooms = /\b(?:toilets?|bathrooms?|restrooms?|washrooms?)\b/.test(query)
  const water = /\b(?:water|thanni|thani)\b/.test(query)
  const facility = restrooms ? 'restroom' : water ? 'water_station' : null
  const wantsDistance = /\b(?:how far|how long|distance|walking time)\b/.test(query)
  const wantsFood = /\b(?:food|canteens?|eat|hungry|lunch|saapadu|sapadu|sappadu|pasikudhu|pasikuthu|juice|coffee)\b/.test(query)
  const pair = wantsDistance && (query.match(/\bfrom (.+?) to (.+)$/) || query.match(/\bbetween (.+?) and (.+)$/))
  const originText = pair?.[1] || query.match(/\b(?:near to|near|from|(?:nearest|closest) .+? to) (.+?)(?: to .+)?$/)?.[1]
  const nearbyOrigin = hasPhrase(query, 'near') && mentions.find(place =>
    mentionedPlaces([place], query.split(' near ')[0]).length && !isFood(place))
  const namedOrigin = nearbyOrigin || (originText && findPlaces(places, placeQuery(originText))[0])
  const contextualOrigin = facility && !originText && !mentions.length && /\b(?:nearest|closest)\b/.test(query) ? previous : null
  const base = namedOrigin || contextualOrigin || gps || gate
  const originNote = offCampus && !namedOrigin && !contextualOrigin ? 'You appear to be off campus. ' : ''
  const source = base?.id ? 'to the ' + displayLocationName(base).replace(/ \/ Entrance$/, '') : 'to your location'

  if (wantsDistance) {
    const dest = pair?.[2] || query.replace(/^.*?\b(?:how far(?: is)?|how long(?: does it take)?|distance|walking time)\b/, '')
      .replace(/^\s*(?:to walk to|to|is)\s+/, '').replace(/\bfrom .+$/, '').trim()
    if (pair && !namedOrigin) return reply('distance', 'Which campus place should I start from?')
    const matches = /^(?:it|there|that place)$/.test(dest) ? (previous ? [previous] : [])
      : dest === 'canteen' ? [get('main-canteen')].filter(Boolean)
        : findPlaces(places, placeQuery(dest || query.replace(/\s+how far$/, '')))
    if (!matches.length) return reply('distance', 'Which place do you want walking distance to?')
    if (matches.length > 1) return placesReply('distance', 'Which destination did you mean?', matches, base)
    const result = placesReply('distance', originNote + 'Estimated walk from ' + (base?.id ? displayLocationName(base) : 'your location') + '.', matches, base)
    const [card] = result.cards
    if (base?.id === matches[0].id) result.text = originNote + 'The start and destination are both ' + displayLocationName(base) + '.'
    else if (card.distance == null) result.text = 'Walking distance is unavailable for this route.'
    return result
  }

  if (/\b(?:parking|park my car|where can i park|parking lot)\b/.test(query)) {
    const parking = get('parking')
    return parking ? venueReply([parking]) : reply('place', 'There is no parking location in the saved map.')
  }
  if (facility) {
    const label = facility === 'restroom' ? 'restroom' : 'water station'
    const notice = /\b(?:ladies|women|female|men|gents|male)\b/.test(query) ? 'The campus map does not record restroom types. ' : ''
    if (originText && !namedOrigin && originText !== 'me') return reply('facility', 'Which campus place should I start from?')
    if (restrooms && water) {
      const toilet = closest(places.filter(place => place.facilities?.includes('restroom')), base)[0]
      const tap = closest(places.filter(place => place.facilities?.includes('water_station')), base)[0]
      const text = `${notice}Closest listed to ${base?.id ? displayLocationName(base) : 'your location'}. Restroom: ${toilet ? displayLocationName(toilet) : 'none saved'}. Drinking water: ${tap ? displayLocationName(tap) : 'none saved'}.`
      return placesReply('facility', originNote + text, [...new Set([toilet, tap].filter(Boolean))], base)
    }
    const specific = !originText && mentions.length === 1 ? mentions[0] : null
    if (specific) {
      const text = specific.facilities?.includes(facility) ? 'The campus map lists a ' + label + ' at ' + displayLocationName(specific) + '.'
        : 'The campus map has no record of a ' + label + ' at ' + displayLocationName(specific) + '.'
      return placesReply('facility', notice + text, [specific])
    }
    const nearest = closest(places.filter(place => place.facilities?.includes(facility)), base).slice(0, 1)
    return placesReply('facility', nearest.length ? originNote + notice + 'Closest listed ' + label + ' ' + source + ' is at ' + names(nearest) + '.'
      : 'I don’t have a matching facility in the saved campus map.', nearest, base)
  }
  if (wantsFood && (originText || target === 'canteen' || !mentions.length)) {
    if (originText && !namedOrigin && originText !== 'me') return reply('food', 'Which campus place should I start from?')
    const sorted = gps || /\b(?:nearest|closest|near|nearby|hungry|eat|juice|coffee)\b/.test(query)
      ? closest(foodNames, base) : [get('main-canteen'), ...foodNames.filter(place => place.id !== 'main-canteen')].filter(Boolean)
    const text = sorted.length ? originNote + 'Food places ' + source.replace(/^to /, 'near ') + '. Menus and opening hours depend on what’s published.'
      : 'I don’t have any food places in the saved campus map.'
    if (/\b(?:nearest|closest)\b/.test(query)) return placesReply('food', text, sorted.slice(0, 1), base)
    return placesReply('food', text, sorted, base)
  }

  if (!/^(?:it|block|building|department|dept|hall|gate|campus|place|location|office|main)$/.test(target) || /\bit(?: dept| department)?$/.test(query)) {
    const exact = findPlaces(places, target)
    if (exact.length) return venueReply(exact)
    const suggestions = findPlaces(places, target, { fuzzy: true })
    if (suggestions.length) return placesReply('place', 'Did you mean one of these places?', suggestions)
  }
  return reply('unknown', 'I couldn’t match that. Try a campus place or event name.', { chips: [...DEFAULT_CHIPS, 'Report a problem'] })
}
