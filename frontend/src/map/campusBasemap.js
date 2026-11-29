import basemap from './campusBasemap.json'

const [south, west, north, east] = basemap.bounds
const bounds = [[south, west], [north, east]]

export const campusMapOptions = {
  minZoom: basemap.minZoom,
  maxZoom: basemap.maxZoom,
  maxBounds: bounds,
  maxBoundsViscosity: 1,
}

export const campusTileOptions = {
  url: '/tiles/{z}/{x}/{y}.png?v=' + basemap.revision,
  tileSize: basemap.tileSize,
  bounds,
  noWrap: true,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
}
