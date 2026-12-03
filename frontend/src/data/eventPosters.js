import manifest from './eventPosters.json' with { type: 'json' }

const none = []

/** Static poster files added by the owner (docs/PUBLISHING.md). The first entry is the banner. */
export function eventPosters(eventId) {
  return manifest.schema === 'event-posters-v1' && Object.hasOwn(manifest.events, eventId)
    ? manifest.events[eventId] : none
}
