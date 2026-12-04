import { displayLocationName } from '../constants.js'
import { searchCampusLocations } from '../routing/searchLocations.js'

const aliases = {
  'admin-block': ['admin', 'admin office', 'principal office', 'reception', 'main block'],
  'biomed-block': ['bme', 'biomedical', 'biomedical engineering', 'biomedical block'],
  'chemical-block': ['chemical', 'chemical engineering'],
  'cdc-block': ['cdc', 'cdc block', 'placement cell'],
  'central-library': ['library'],
  'cse-block': ['cse', 'computer science', 'computer science engineering'],
  'it-block': ['it', 'information technology'],
  'ece-block': ['ece', 'electronics and communication'],
  'eee-block': ['eee', 'electrical engineering'],
  'main-gate': ['entrance', 'main entrance'],
  'mech-block': ['mech', 'mechanical'],
  'medical-center': ['dispensary', 'medical centre'],
  'mini-hall-1': ['mini hall'],
  'open-air-theatre': ['oat', 'open air theater'],
  'snu-academic': ['snu'],
  'tcs-auditorium': ['auditorium', 'main audi'],
  'food-snowcube': ['snowcube'],
}

export function normalize(value = '') {
  return value.toLowerCase().normalize('NFKC')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(?:wheres|wher is)\b/g, 'where is')
    .replace(/\bwhats\b/g, 'what is')
    .replace(/\b(today|tomorrow|yesterday)s\b/g, '$1')
    .replace(/\bblok\b/g, 'block')
    .replace(/\b(?:innaiku|inniku|innikki|innaikku)\b/g, 'today')
    .replace(/\b(?:naalaiku|naalaikku|nalaikku)\b/g, 'tomorrow')
    .replace(/\b(?:netru|nethu)\b/g, 'yesterday')
    .replace(/\b(?:pakkathula|pakkam)\b/g, 'near')
    .replace(/\b(?:eppo|yeppo)\b/g, 'when')
    .replace(/\b(?:evlo dhooram|evlo dooram)\b/g, 'how far')
    .replace(/\b(?:ssn|machan|da|bro|pls|please)\b/g, ' ')
    .replace(/\s+/g, ' ').trim()
}

export const hasPhrase = (text, phrase) => !!phrase && (' ' + text + ' ').includes(' ' + phrase + ' ')
const names = place => [...new Set([displayLocationName(place), place.name, place.id, ...(aliases[place.id] || [])].map(normalize))]

export function placeQuery(query) {
  return query
    .replace(/^(?:(?:hi|hey|hello|can you|could you|tell me|show me|i need to (?:find|get to|go to)|where (?:is|are|can i find|can i get to)|how (?:(?:do i|can i|to) )?(?:get to|reach|go to)|(?:give me )?directions? (?:for|to)|take me to|navigate to|route to|go to|find) +)+/, '')
    .replace(/^(?:(?:i want to go to|how can i go|way to|where|i am looking for|can i get directions to|which block is) +)?(?:the |a )?/, '')
    .replace(/\b(?:from here|on campus)\b/g, '')
    .replace(/\s*(?:enga|enge|engae|yenga)(?: (?:irukku|iruku|irukkum|iruk|kedaikkum))?.*$/, '')
    .replace(/\s+(?:ku |kku )?(?:(?:epdi|eppadi|yeppadi)(?: (?:poganum|pogalam|poradhu|porathu|poga))?|vazhi sollu(?:nga)?|vali sollu(?:nga)?)$/, '')
    .replace(/\s+(?:ku |kku )?poganum$/, '')
    .replace(/(?:\s+(?:located|dept|department|location|where))+$/, '').trim()
}

export function mentionedPlaces(places, query) {
  const hits = places.flatMap(place => names(place).flatMap(name => {
    if (name === 'it' || !hasPhrase(query, name)) return []
    return [{ place, length: name.length }]
  }))
  const longest = Math.max(0, ...hits.map(hit => hit.length))
  return [...new Set(hits.filter(hit => hit.length === longest).map(hit => hit.place))]
}

export function findPlaces(places, target, { fuzzy = false } = {}) {
  if (!target) return []
  const exact = places.filter(place => names(place).includes(target))
  if (target === 'sports complex' || target === 'sports') return places.filter(place => place.id.startsWith('sports-complex'))
  if (target === 'fountain') return places.filter(place => ['ssn-fountain', 'clock-tower'].includes(place.id))
  if (exact.length) return exact
  if (target === 'ground') return places.filter(place => /ground/.test(normalize(displayLocationName(place))))
  if (target === 'hostel') return places.filter(place => place.category === 'hostel')
  const partial = places.filter(place => names(place).some(name => hasPhrase(name, target)))
  if (partial.length) return partial
  if (!fuzzy || !/^[a-z]{4,15}$/.test(target)) return []
  // Use the app's fuzzy search, but only for a short name with a single
  // spelling mistake or transposition. Ask for confirmation with a card.
  return searchCampusLocations(places, target).filter(place => names(place).some(name =>
    name.split(' ').some(word => closeSpelling(target, word)),
  )).slice(0, 3)
}

function closeSpelling(a, b) {
  if (Math.abs(a.length - b.length) > 1 || b.length < 4) return false
  const index = [...a].findIndex((letter, i) => letter !== b[i])
  if (index < 0) return a.length !== b.length
  const tail = a.slice(index)
  const other = b.slice(index)
  if (a.length !== b.length) return tail.slice(a.length > b.length ? 1 : 0) === other.slice(b.length > a.length ? 1 : 0)
  return tail.slice(1) === other.slice(1) ||
    (tail[0] === other[1] && tail[1] === other[0] && tail.slice(2) === other.slice(2))
}
