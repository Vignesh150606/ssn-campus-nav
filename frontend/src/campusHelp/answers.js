import { displayLocationName, CATEGORY_META } from '../constants.js'
import { haversine } from '../utils/geo.js'
import { campusDay } from '../utils/campusDate.js'
import { findPlaces, hasPhrase, mentionedPlaces, normalize, placeQuery } from './entities.js'

const campusTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })
const DEFAULT_CHIPS = ['Find the library', 'Nearest restroom', 'Events today']
const reportText = 'The report form is not available yet.'
const missingContent = /\b(?:wi fi|wifi|atm|bank|xerox|printouts?|stationery|bus|exam cell|gym|biotech|lost and found|security|wheelchair|accessible|contact|phone number|opening hours|college timings|fest rules|register|registration|who is the principal)\b/
const isFood = place => place && ['food', 'dining'].includes(place.category)
const calendar = (now, offset) => campusDay(new Date(now.getTime() + offset * 86_400_000))
const hhmm = value => value?.slice(0, 5) || ''
const when = event => event.date + ' ' + hhmm(event.start_time)
const normalizeEvents = value => normalize(value).replace(/\b(workshops|competitions|talks|concerts)\b/g, word => word.slice(0, -1))
const knownTypes = /\b(?:dance|technical|cultural|workshops?|competitions?|talks?|concerts?|robotics|music|sports)\b/

function reply(kind, text, options = {}) {
  return { kind, text, chips: DEFAULT_CHIPS, context: {}, ...options }
}

export function answerCampusQuestion(input, {
  places = [], schedule, menus, menuCoverage, position, bounds,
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
      context: { venueId }, chips: venueId ? ['How do I get there?', 'Events here', 'Nearest water', ...(isFood(candidates[0]) ? ['Today’s menu'] : [])] : DEFAULT_CHIPS,
    })
  }
  const venueReply = candidates => placesReply('place', candidates.length === 1
    ? candidates[0].description || displayLocationName(candidates[0]) + ' is on the campus map.'
    : 'Which place did you mean?', candidates)
  const eventStatus = event => event.date < today || (event.date === today && hhmm(event.end_time) && hhmm(event.end_time) <= clock)
    ? 'Ended' : event.date === today && hhmm(event.start_time) && hhmm(event.start_time) <= clock ? 'Now' : 'Next'
  const eventCards = list => list.slice(0, 4).map(event => {
    const venueId = event.location_id || event.location?.id
    const venue = get(venueId)
    return {
      type: 'event', id: event.id, name: event.name, venueId: venue?.id, venueName: venue && displayLocationName(venue),
      date: event.date, start: hhmm(event.start_time), end: hhmm(event.end_time), status: eventStatus(event),
    }
  })
  const calendarLink = { label: 'Open fest schedule', to: '/events' }
  const eventReply = (kind, text, list, more = 0) => {
    const cards = eventCards(list)
    const venueId = kind === 'event' ? cards[0]?.venueId : undefined
    const venue = get(venueId)
    return reply(kind, text, {
      cards, extraCount: more, context: { venueId }, venueId,
      links: [...cards.map(card => ({ label: card.name, to: '/event/' + card.id })),
        ...(venue ? [{ label: 'Directions to ' + displayLocationName(venue), to: '/location/' + venue.id }] : []), calendarLink],
      chips: ['Events today', 'Events now', 'Next event'],
    })
  }

  if (/\b(?:emergency|first aid|medical|dispensary|hospital|feel sick|feel ill|injured|hurt|mayakkam)\b/.test(query)) {
    const clinic = get('medical-center')
    return placesReply('medical', 'The campus map lists the Medical Center for first aid. If you need urgent help, alert someone nearby now.', clinic ? [clinic] : [])
  }
  if (!query && /[\u0B80-\u0BFF]/u.test(input)) return reply('unknown', 'Try typing the place or event name using the English alphabet.')
  if (/\b(?:report (?:a |an )?(?:problem|issue)|feedback)\b/.test(query)) return reply('report', reportText)
  if (missingContent.test(query) || /\b(?:canteen|food court)\b.*\b(?:hours|open|close)\b/.test(query)) {
    return reply('unavailable', 'I don’t have verified campus information for that yet.', { chips: ['Find a place', 'Report a problem'] })
  }
  if (/\b(?:offline|without internet|no internet)\b/.test(query)) {
    return reply('help', 'Open Campus Navigator online once to save campus data. The map, walking routes, and campus help can then use that saved data offline. The schedule and menus show information from the last saved publication.')
  }
  if (/^(?:hi|hey|hello|vanakkam|good morning|good afternoon|good evening|thanks|thank you|nandri|ok|okay|bye)$/.test(query)) {
    const text = /thanks|thank you|nandri/.test(query) ? 'You’re welcome.' : query === 'bye' ? 'See you around campus!' : 'Hi! What are you looking for?'
    return reply('social', text)
  }
  if (/^(?:help|what can you do|who made you|find a place)$/.test(query)) {
    return reply('help', 'Ask me for directions, food, restrooms, road closures or the fest schedule.')
  }
  if (/\bwhere am i\b/.test(query)) {
    if (!gps) return reply('position', offCampus ? 'Your location appears to be off campus.' : 'I don’t have your location. Turn on location on the map to see where you are.')
    const near = closest(places, gps).slice(0, 1)
    return placesReply('position', near.length ? 'Your location is near ' + names(near) + '.' : 'Your location is inside the campus map.', near, gps)
  }
  if (/^(?:(?:how do i (?:get|go)|can you take me|directions|go|navigate)(?: to)? )?(?:there|that place)$/.test(query)) {
    return previous ? venueReply([previous]) : reply('unknown', 'Which campus place do you want directions to?')
  }
  if (/\b(?:closures?|closed|blocked)\b/.test(query)) {
    const closed = closures?.filter(segment => segment.closed) || []
    const text = !closures ? 'No road status is saved on this device yet.' : closed.length
      ? 'Saved road closures: ' + closed.map(segment => segment.name).filter(Boolean).join(', ') + '. Directions use the saved road status.'
      : 'There are no closures in the saved road status.'
    return reply('closures', text, { chips: ['Find the library', 'Directions to Main Gate'] })
  }

  const listed = schedule || []
  const exactEvents = listed.filter(event => {
    const name = normalize(event.name)
    return name.length >= 3 && hasPhrase(query, name)
  })
  if (exactEvents.length === 1) {
    const [event] = exactEvents
    return eventReply('event', event.name + ' is listed in the saved schedule.', exactEvents)
  }
  if (exactEvents.length > 1) return eventReply('events', 'I found several events with those names.', exactEvents, Math.max(0, exactEvents.length - 4))

  const asksEvents = /\b(?:events?|schedule|invente|instincts|what is happening|what is on|workshops?)\b/.test(query)
  const wantsMenu = /\bmenus?\b/.test(query)
  const mentions = mentionedPlaces(places, query)
  const foodNames = places.filter(isFood)
  const menuVenue = mentions.find(isFood) || (context.pending === 'menu' && findPlaces(foodNames, target)[0]) ||
    (wantsMenu && isFood(previous) ? previous : null)
  if (wantsMenu || (context.pending === 'menu' && menuVenue)) {
    if (!menuVenue || /food and menus/.test(query)) return reply('menu', 'Which canteen or food court menu would you like?', {
      context: { pending: 'menu' }, chips: ['Main Canteen', 'Aswins Food Court', 'Snow Cube'],
    })
    // The app shows today's menu. Other dates have an explicit response.
    if (/\b(?:tomorrow|yesterday|next week)\b/.test(query)) return placesReply('menu', 'I can look up today’s saved menu.', [menuVenue])
    const coversToday = !menuCoverage || (menuCoverage.date_from && today >= menuCoverage.date_from &&
      (menuCoverage.future_complete === true || (menuCoverage.date_to && today <= menuCoverage.date_to)))
    const menu = coversToday && menus?.[menuVenue.id]?.[today]
    const text = !coversToday ? 'The saved menu data does not cover today.' : menu?.description ||
      (menu ? 'Today’s menu is published as an image. You can find it in the venue’s route preview.' : 'There is no saved menu for today at this venue.')
    return placesReply('menu', text, [menuVenue])
  }

  if (asksEvents) {
    if (!schedule) return eventReply('events', 'The fest schedule hasn’t been saved on this device yet.', [])
    const eventQuery = query.replace(/\bin (?:the )?(?:fest )?schedule\b/g, 'schedule')
    const venueFilter = eventQuery.match(/\b(?:at|in|near) (.+)$/)?.[1]
    const venueIds = venueFilter ? findPlaces(places, placeQuery(venueFilter.replace(/\b(?:today|tomorrow|now)\b/g, '').trim())).map(place => place.id)
      : hasPhrase(query, 'events here') ? (previous ? [previous.id] : []) : null
    if (venueIds?.length === 0) return eventReply('events', 'Which venue should I check for events?', [])
    const fest = query.match(/\b(invente|instincts)\b/)?.[1]
    const day = /\btomorrow\b/.test(query) ? calendar(now, 1) : /\byesterday\b/.test(query) ? calendar(now, -1)
      : /\b(today|now|tonight)\b/.test(query) ? today : null
    const next = /\bnext\b/.test(query)
    // Terms before/after "events" (including words such as dance and technical)
    // must occur in public text. Qualifiers like venue and date are separate.
    const filterText = eventQuery.replace(/\b(?:at|in|near) .+$/, '')
      .replace(/\b(?:what is happening|what events are on|what is on|show me|what are the|are there any|fest schedule|show|me|the|any|which|what|on|are|events?|schedule|invente|instincts|today|tomorrow|yesterday|now|next|tonight|here|upcoming|fest|is|happening)\b/g, ' ')
      .trim().split(/\s+/).filter(Boolean)
    const terms = normalizeEvents(filterText.join(' ')).split(' ').filter(Boolean)
    if (knownTypes.test(query) && terms.length === 0 && !venueFilter) return eventReply('events', 'Try a category or an event name from the schedule.', [])
    const matches = listed.filter(event =>
      (!day || event.date === day) && (!venueIds || venueIds.includes(event.location_id || event.location?.id)) &&
      (!fest || normalize(event.fest) === fest) &&
      (day && day < today || eventStatus(event) !== 'Ended') &&
      (!hasPhrase(query, 'now') || eventStatus(event) === 'Now') &&
      (!next || when(event) > today + ' ' + clock) &&
      terms.every(term => hasPhrase(normalizeEvents([event.name, event.category, event.department, event.description].filter(Boolean).join(' ')), term)),
    ).sort((a, b) => when(a).localeCompare(when(b)))
    if (next && matches.length) return eventReply('events', 'The next matching event is:', matches.slice(0, 1))
    return eventReply('events', matches.length ? 'From the saved fest schedule:' : 'I couldn’t find a matching event in the saved schedule.', matches, Math.max(0, matches.length - 4))
  }

  const facility = /\b(?:toilets?|bathrooms?|restrooms?|washrooms?)\b/.test(query) ? 'restroom'
    : /\b(?:water|thanni|thani)\b/.test(query) ? 'water_station' : null
  const wantsDistance = /\b(?:how far|how long|distance|walking time)\b/.test(query)
  const wantsFood = /\b(?:food|canteens?|eat|hungry|lunch|saapadu|sapadu|sappadu|pasikudhu|pasikuthu|juice|coffee)\b/.test(query)
  const originText = query.match(/\b(?:near to|near|from|(?:nearest|closest) .+? to) (.+?)(?: to .+)?$/)?.[1]
  const namedOrigin = originText && findPlaces(places, placeQuery(originText))[0]
  const base = namedOrigin || gps || gate
  const originNote = offCampus && !namedOrigin ? 'You appear to be off campus. ' : ''
  const source = base?.id ? 'to the ' + displayLocationName(base).replace(/ \/ Entrance$/, '') : 'to your location'

  if (wantsDistance) {
    const dest = query.replace(/^.*?\b(?:how far(?: is)?|how long(?: does it take)?(?: to walk)?|distance|walking time)\b/, '')
      .replace(/^\s*(?:to|is)\s+/, '').replace(/\bfrom .+$/, '').trim()
    const matches = dest === 'canteen' ? [get('main-canteen')].filter(Boolean) : findPlaces(places, placeQuery(dest))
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
    const specific = !originText && mentions.length === 1 ? mentions[0] : null
    if (specific) {
      const text = specific.facilities?.includes(facility) ? 'The campus map lists a ' + label + ' at ' + displayLocationName(specific) + '.'
        : 'The campus map has no record of a ' + label + ' at ' + displayLocationName(specific) + '.'
      return placesReply('facility', notice + text, [specific])
    }
    if (originText && !namedOrigin && originText !== 'me') return reply('facility', 'Which campus place should I start from?')
    const nearest = closest(places.filter(place => place.facilities?.includes(facility)), base).slice(0, 1)
    return placesReply('facility', nearest.length ? originNote + notice + 'Closest listed ' + label + ' ' + source + ' is at ' + names(nearest) + '.'
      : 'I don’t have a matching facility in the saved campus map.', nearest, base)
  }
  if (wantsFood && (target === 'canteen' || !mentions.length)) {
    if (originText && !namedOrigin && originText !== 'me') return reply('food', 'Which campus place should I start from?')
    const sorted = /\b(?:nearest|closest|near|nearby|hungry|eat|juice|coffee)\b/.test(query)
      ? closest(foodNames, base) : [get('main-canteen'), ...foodNames.filter(place => place.id !== 'main-canteen')].filter(Boolean)
    const text = sorted.length ? originNote + 'Food places ' + source.replace(/^to /, 'near ') + '. Menus and opening hours depend on what’s published.'
      : 'I don’t have any food places in the saved campus map.'
    if (/\b(?:nearest|closest)\b/.test(query)) return placesReply('food', text, sorted.slice(0, 1), base)
    return placesReply('food', text, sorted, base)
  }

  if (!/^(?:it|block|building|department|dept|hall|gate|sports|campus|place|location|office|main)$/.test(target) || /\bit(?: dept| department)?$/.test(query)) {
    const exact = findPlaces(places, target)
    if (exact.length) return venueReply(exact)
    const suggestions = findPlaces(places, target, { fuzzy: true })
    if (suggestions.length) return placesReply('place', 'Did you mean one of these places?', suggestions)
  }
  return reply('unknown', 'I couldn’t match that. Try a campus place or event name.', { chips: [...DEFAULT_CHIPS, 'Report a problem'] })
}
