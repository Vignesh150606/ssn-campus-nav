import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { answerCampusQuestion } from '../src/campusHelp/answers.js'

const places = JSON.parse(readFileSync(new URL('../public/data/locations.json', import.meta.url)))
const { bounds } = JSON.parse(readFileSync(new URL('../src/map/campusBasemap.json', import.meta.url)))
const now = new Date('2026-12-02T20:15:00Z') // 01:45 IST on December 3
const schedule = [
  { id: 'robotics-demo', name: 'Robotics Demo', date: '2026-12-03', start_time: '01:30', end_time: '02:30', location_id: 'tcs-auditorium' },
  { id: 'poster-walk', name: 'Poster Walk', date: '2026-12-04', start_time: '09:00', end_time: '10:00', location_id: 'cse-block' },
]
const menuPhoto = { file: '/menus/main-canteen-2026-11-01.webp', date: '2026-11-01', alt: 'Fixture menu photo' }
const menuPhotos = { 'main-canteen': menuPhoto }
const answer = (question, context) => answerCampusQuestion(question, { places, bounds, now, schedule, menuPhotos, ...context })

for (const question of ['Where is Main Auditorium?', 'route to the auditorium', 'main auditorium enga irukku']) {
  assert.deepEqual(answer(question).links, [{ label: 'Directions to Main Auditorium', to: '/location/tcs-auditorium' }])
}
assert.equal(answer('CSE dept enga irukku').venueId, 'cse-block')
assert.equal(answer('How do I get there?', { previousVenueId: 'cse-block' }).venueId, 'cse-block')
assert.equal(answer('How do I get there?').links, undefined)
assert.match(answer('Nearest restroom').text, /to the Main Gate/)
assert.match(answer('Nearest drinking water', { position: places[0] }).text, /to your location/)
const mainCanteen = places.find(place => place.id === 'main-canteen')
assert.equal(answer('Nearest canteen', { position: mainCanteen }).venueId, 'main-canteen')
assert.match(answer('restroom at CSE Block').text, /lists a restroom at CSE Block/)
assert.deepEqual(answer('Main Canteen menu').menuPhoto, menuPhoto)
assert.deepEqual(answer('Main Canteen menu tomorrow').menuPhoto, menuPhoto)
assert.match(answer('Main Canteen menu tomorrow').text, /dated photos/)
assert.match(answer('Main Canteen menu', { menuPhotos: {} }).text, /no menu photo/i)
assert.equal(answer('What is happening on the schedule now?').links[0].to, '/event/robotics-demo')
assert.equal(answer('Events today').links[0].to, '/event/robotics-demo')
assert.equal(answer('What’s happening today?').links[0].to, '/event/robotics-demo')
assert.equal(answer('Events tomorrow').links[0].to, '/event/poster-walk')
assert.equal(answer('Where is Robotics Demo?').links[1].to, '/location/tcs-auditorium')
assert.match(answer('Events today', { schedule: undefined }).text, /hasn’t been saved/)
assert.match(answer('Will the map work offline?').text, /save campus data/)
assert.equal(answer('What is the weather in Chennai?').links, undefined)
assert.equal(answer('Directions to Atlantis').links, undefined)
console.log('PASS: campus answers, English and Tanglish, directions, facility lookup, menu dates, fest schedule and unsupported questions.')

const cases = JSON.parse(readFileSync(new URL('./campus_help_questions.json', import.meta.url)))
const archive = JSON.parse(readFileSync(new URL('../src/data/instincts26.json', import.meta.url)))
const event = (id, name, location_id, start_time, end_time, fields = {}) => ({
  id, name, location_id, date: '2026-12-03', start_time, end_time, fest: 'Invente', ...fields,
})
const events = [
  event('robo-race', 'Robo Race', 'mech-block', '11:00', '13:00', { category: 'Technical' }),
  event('group-dance', 'Group Dance', 'open-air-theatre', '17:00', '18:00', { fest: 'Instincts' }),
  event('tech-quiz', 'Tech Quiz', 'cse-block', '09:00', '10:00', { date: '2026-12-04', category: 'Technical', fest: 'Demo Fest' }),
  ...Array.from({ length: 6 }, (_, i) => event('workshop-' + (i + 1), 'Workshop ' + (i + 1), 'it-block', '14:00', '15:00')),
]
const failures = []
const expandedEvents = [
  { ...events[0], registration_link: 'https://example.test/register' },
  { ...events[1], category: 'Dance competition' },
  ...events.slice(2),
  event('security-workshop', 'Cyber Security Workshop', 'cse-block', '15:00', '16:00'),
  event('medical-quiz', 'Medical Quiz', 'biomed-block', '15:00', '16:00'),
  event('paper-presentation', 'Paper Presentation 2026', 'cse-block', '16:00', '17:00'),
  event('future-talk', 'Future Talk', 'cse-block', '16:00', '17:00', { date: '2026-12-20' }),
  event('reels-of-fire', 'Reels of Fire', 'tcs-auditorium', '09:00', '11:00', { date: '2026-12-03' }),
]
for (const test of cases) {
  const inputs = {
    places, bounds, schedule: test.fixture === 'expanded' ? expandedEvents : events,
    archive: test.archives ? archive : [], menuPhotos: test.noPhoto ? {} : menuPhotos,
    now: new Date('2026-12-03T' + (test.at || '12:00') + ':00+05:30'),
    route: () => ({ distance_m: 123, eta_minutes: 2 }),
    position: test.atPlace ? places.find(place => place.id === test.atPlace) : test.offCampus ? { lat: 13, lng: 80.25 } : null,
    closures: [{ id: 'sports-road', name: 'Sports Complex Road', closed: true }],
  }
  let result
  for (const question of test.question.split(' => ')) {
    result = answerCampusQuestion(question, { ...inputs, context: result?.context })
  }
  // Read the existing link format for the baseline. The improved engine can
  // also expose structured cards and a computed origin.
  const links = result.links || []
  const placeIds = result.cards?.filter(card => card.type === 'place').map(card => card.id)
    ?? links.filter(link => link.to.startsWith('/location/')).map(link => link.to.split('/').at(-1))
  const eventIds = result.cards?.filter(card => card.type === 'event').map(card => card.id)
    ?? links.filter(link => link.to.startsWith('/event/')).map(link => link.to.split('/').at(-1))
  const checks = [
    test.places && [JSON.stringify([...placeIds].sort()), JSON.stringify([...test.places].sort()), 'places'],
    test.firstPlace && [placeIds[0], test.firstPlace, 'first place'],
    test.bothFacilities && [['restroom', 'water_station'].every(facility => result.cards?.some(card => card.facilities?.includes(facility))), true, 'both facilities'],
    test.events && [JSON.stringify(eventIds), JSON.stringify(test.events), 'events'],
    test.kind && [result.kind, test.kind, 'intent'],
    test.origin && [result.originId, test.origin, 'origin'],
    test.minPlaces && [placeIds.length >= test.minPlaces, true, 'place count'],
    test.status && [result.cards?.find(card => card.type === 'event')?.status, test.status, 'event status'],
    test.menuPhoto && [result.menuPhoto?.file, menuPhoto.file, 'dated menu photo'],
    test.eventStatus && [result.cards?.find(card => card.type === 'event')?.status, test.eventStatus, 'event card badge'],
    test.extra != null && [result.extraCount, test.extra, 'additional events'],
    test.noLinks && [placeIds.length + eventIds.length + links.length, 0, 'link count'],
    test.textIncludes && [result.text.toLowerCase().includes(test.textIncludes.toLowerCase()), true, 'answer text'],
  ].filter(Boolean)
  const problems = checks.filter(([actual, expected]) => actual !== expected)
  if (problems.length) failures.push(`${test.question}: ${problems.map(([actual, expected, label]) => `${label} expected ${expected}, got ${actual}`).join('; ')}`)
}
for (const failure of failures) console.error(failure)
console.log(`Golden questions: ${cases.length - failures.length}/${cases.length} passed.`)
assert.equal(failures.length, 0, 'Golden question failures')
