// Shared design tokens (mirrors src/index.css custom properties) and
// category -> color/label mapping used by the map markers, chips and lists.

export const CATEGORY_META = {
  academic:   { label: 'Academic block', color: '#3A6EA5' },
  hostel:     { label: 'Hostel',          color: '#8E6C88' },
  dining:     { label: 'Food & dining',   color: '#E07414' },
  gate:       { label: 'Gate',            color: '#1FB6A6' },
  library:    { label: 'Library',         color: '#5C6470' },
  auditorium: { label: 'Auditorium / venue', color: '#E03E52' },
  sports:     { label: 'Sports',          color: '#2E9E5B' },
  admin:      { label: 'Admin',           color: '#6B7280' },
  medical:    { label: 'Medical',         color: '#D7263D' },
  parking:    { label: 'Parking',         color: '#9AA5B1' },
  landmark:   { label: 'Landmark',        color: '#9C6ADE' },
}

// Main Canteen is stored as "food"; visitors find it under Food & dining.
export const categoryKey = category => category === 'food' ? 'dining' : category

export const FEST_META = {
  Invente:   { label: 'Invente · Tech Fest',     color: '#E03E52' },
  Instincts: { label: 'Instincts · Cultural Fest', color: '#1FB6A6' },
}

// Keep venue display names consistent across surfaces while preserving
// the stored names and stable venue IDs.
export const LOCATION_NAME_OVERRIDES = {
  'tcs-auditorium': 'Main Auditorium',
  'mini-hall-1':    'Mini Auditorium',
  'clock-tower':    'SSN Clock Tower',
  'food-aswins':    'Aswins Food Court',
}

/** Canonical display name for a venue/location. Accepts either a location
 *  object ({id, name, ...}) or an id + fallback name pair. Always prefer
 *  this over reading `.name` directly when the value will be shown to a
 *  user (search, map, bottom sheet, navigation, admin, food menu,
 *  route preview, share links — anywhere a venue name appears). */
export function displayLocationName(locOrId, fallbackName) {
  if (locOrId && typeof locOrId === 'object') {
    const id = locOrId.id ?? locOrId.location_id
    return LOCATION_NAME_OVERRIDES[id] || locOrId.name || fallbackName || id || '—'
  }
  return LOCATION_NAME_OVERRIDES[locOrId] || fallbackName || locOrId || '—'
}
