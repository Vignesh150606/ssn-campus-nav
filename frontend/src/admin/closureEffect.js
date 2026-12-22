import graph from '../../public/data/graph.json'
import locations from '../../public/data/locations.json'
import { findRoute } from '../offline/offlineRouter'

const START = 'main-gate'

/** Names of the places that lose their directions from the main gate if this road closes too. */
export function placesCutOff(segments, segment) {
  const after = segments.map(item => (item.id === segment.id ? { ...item, closed: true } : item))
  return locations
    .filter(place => place.id !== START &&
      !findRoute(graph, segments, START, place.id).blocked && findRoute(graph, after, START, place.id).blocked)
    .map(place => place.name)
}
