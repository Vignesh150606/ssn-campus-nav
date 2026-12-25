/**
 * MapView — Phase 4A Premium Google Maps Navigation Experience
 *
 * New features:
 *  1. True Heading-Up navigation via leaflet-rotate (map.setBearing)
 *  2. Google Maps-style camera: user in lower-third with look-ahead
 *  3. Smart dynamic zoom: only changes near turns / destination / reroute
 *  4. Premium Google Maps-style user location marker (arrow + dot)
 *  5. Premium route rendering: thick blue line with subtle glow
 *  6. Smooth transitions on all camera / rotation / zoom changes
 *
 * Unchanged:
 *  - GPX / KML / Dijkstra / routing graph — not touched
 *  - Events and search are handled by their own components
 *  - Voice guidance, rerouting logic — not touched
 */

// ── leaflet-rotate must be imported BEFORE L/MapContainer so it can
//    patch L.Map.prototype with setBearing / getBearing.
import 'leaflet-rotate'

import { useEffect, useRef, useCallback, useMemo, useState } from 'react'
import { MapContainer, TileLayer, Marker, Polyline, useMap, Circle, Tooltip, Popup } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { CATEGORY_META, categoryKey, displayLocationName } from '../constants'
import { isCampusTile } from '../../pwa/runtimeCaching.tiles'
import { campusMapOptions, campusTileOptions } from '../map/campusBasemap'
import { previewLine, remainingLine } from '../utils/routeDisplay'
import { installSteadyMotion } from '../map/steadyMotion'
import { compassHeading } from '../hooks/useCompassHeading'

installSteadyMotion(L)

function keepLeafletPinchZoom(map) {
  // Leaflet and leaflet-rotate both register a pinch handler. Keep the
  // built-in one because touch rotation is disabled on this map.
  map?.touchGestures?.disable()
}

function CacheVisibleTilesAfterInstall() {
  const map = useMap()
  useEffect(() => {
    const worker = navigator.serviceWorker
    if (!worker) return
    const cacheViewed = () => {
      if (!worker.controller || navigator.onLine === false) return
      // First-visit images may have loaded BEFORE the worker took control.
      // Reuse the browser HTTP cache for only the already displayed tiles;
      // Workbox then saves them. No redraw, bulk prefetch or forced reload.
      const loaded = map.getContainer().querySelectorAll('img.leaflet-tile-loaded')
      const urls = new Set(Array.from(loaded).filter(img => img.complete && img.naturalWidth > 0).map(img => img.src))
      for (const src of urls) {
        const url = new URL(src)
        if (isCampusTile({ url, sameOrigin: url.origin === window.location.origin })) {
          fetch(src, { cache: 'force-cache' }).catch(() => {})
        }
      }
    }
    worker.addEventListener('controllerchange', cacheViewed)
    return () => worker.removeEventListener('controllerchange', cacheViewed)
  }, [map])
  return null
}

// Root-cause hardening (post-4A crash fix): leaflet-rotate's own patches to
// L.Marker, L.GridLayer, L.Popup, L.Tooltip and L.SVG/L.Canvas (Renderer)
// all read/write `el._leaflet_pos` via L.DomUtil.getPosition/setPosition
// without checking that `el` is defined first — confirmed by reading the
// plugin's source directly (e.g. its GridLayer.getEvents() reads
// `this._map._rotate` with no null-check on `this._map`, and several
// layers read `getPosition(this._container)`/`getPosition(marker._icon)`
// the same way). In a single-page app, these can fire from a throttled
// callback (leaflet-rotate throttles GridLayer's 'rotate' → tile reposition)
// that lands a tick *after* React/react-leaflet has already torn the map
// down and removed those DOM elements — at which point the element is
// undefined and the read throws, crashing whatever happens to be mounted
// at that moment (which looked, from the outside, like an unrelated page
// being "randomly blank").
//
// Rather than patch the library in node_modules (lost on every reinstall)
// or chase every individual call site across 5+ files, this wraps the two
// shared primitives every one of those call sites funnels through, so an
// undefined element becomes a safe no-op instead of a thrown TypeError —
// closing the entire class of bug at its root, regardless of which layer
// type triggers it. This runs once, at module load, after the imports
// above have finished executing (leaflet-rotate's own monkey-patch of
// these same two functions has already applied by this point, so this
// wraps ITS versions, not the original Leaflet ones).
const _getPosition = L.DomUtil.getPosition
const _setPosition = L.DomUtil.setPosition
L.DomUtil.getPosition = function (el) {
  if (!el) return new L.Point(0, 0)
  return _getPosition.call(this, el)
}
L.DomUtil.setPosition = function (el, ...rest) {
  if (!el) return
  return _setPosition.call(this, el, ...rest)
}

// leaflet-rotate ignores the screen's turn on Android and accepts readings that
// do not know north, so its compass uses this app's own heading instead.
L.Map.CompassBearing.include({
  _onDeviceOrientation(event) {
    const heading = compassHeading(event)
    if (heading !== null) this._map.setBearing(360 - heading)
  },
})

// ─────────────────────────────────────────────────────────────────────────
// Priority 1 (Phase 4.3) — ONE Heading-Up implementation, not two.
//
// leaflet-rotate ships its own native rotate control (node_modules/
// leaflet-rotate/src/control/Rotate.js) — a separate, rival system whose
// "Compass mode" reads DeviceOrientationEvent directly with zero
// smoothing (node_modules/leaflet-rotate/src/map/handler/
// CompassBearing.js: `this._map.setBearing(angle - deviceOrientation)` on
// every raw sample, throttled only to 100ms) — confirmed as the actual
// source of both the jitter and the tile-buffer-outrunning black flash on
// fast spins, since it bypasses useNavCamera's GPS-course preference /
// stationary lock / impossible-jump rejection / confidence-window
// smoothing entirely.
//
// Rather than run two competing systems, this native button is now the
// ONLY heading-up UI in the app — but its behaviour is fully replaced.
// By default (Smart mode), map.compassBearing is never enabled — nothing
// below calls .enable() on it in that mode, and touchRotate={false} on
// MapContainer keeps the other rival sub-mode off too. Clicking the
// button just calls back into React via map._headingUpToggle, and its
// highlighted state mirrors map._headingUpActive instead of
// map.compassBearing.enabled(), regardless of mode. The actual rotation
// is applied by NavigationController's applyBearing(), driven by
// useNavCamera's already-smoothed mapHeading — so this is a UI/control
// swap, not a new rotation system. This is an app-level override, not a
// node_modules patch (same reasoning as the DomUtil wrap above), so it
// survives every `npm install`/reinstall of leaflet-rotate.
//
// Priority 1 (Phase 4.5) — Native Leaflet is now the DEFAULT heading-up
// mode: it enables map.compassBearing directly (see the
// NavigationController effects below), wrapped with a small dead-zone +
// light smoothing around map.setBearing() to blunt magnetometer jitter
// without rebuilding Smart mode's full pipeline. Smart mode (this file's
// own GPS/compass fusion) stays selectable in Navigation Settings. The
// button's role never changes either way — it always just flips
// headingUp — only which system answers that flip differs by mode.
if (L.Control.Rotate) {
  L.Control.Rotate.prototype._cycleState = function () {
    if (!this._map) return
    this._map._headingUpToggle?.()
  }
  L.Control.Rotate.prototype._restyle = function () {
    if (!this._map || !this._link) return
    const active = !!this._map._headingUpActive
    L.DomUtil[active ? 'addClass' : 'removeClass'](this._link, 'heading-up-active')
  }
}

const CAMPUS_CENTER = [12.7510, 80.1970]

function FocusPlace({ place }) {
  const map = useMap()
  useEffect(() => {
    const centerOnPlace = () => map.setView([place.lat, place.lng], map.getZoom(), { animate: false })
    centerOnPlace()
    map.on('resize', centerOnPlace)
    return () => { map.off('resize', centerOnPlace) }
  }, [map, place])
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
//  Location / destination markers
// ─────────────────────────────────────────────────────────────────────────────

// Places that share one surveyed coordinate would hide each other. Spread them a few
// metres apart for drawing only: routing and selection keep the real coordinates.
const sharedMarkerCache = new WeakMap()
function markerPositions(locations) {
  let positions = sharedMarkerCache.get(locations)
  if (positions) return positions
  const groups = new Map()
  for (const loc of locations) {
    const key = loc.lat.toFixed(6) + ',' + loc.lng.toFixed(6)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(loc.id)
  }
  positions = new Map()
  for (const ids of groups.values()) {
    if (ids.length < 2) continue
    const base = locations.find(loc => loc.id === ids[0])
    ids.forEach((id, index) => positions.set(id, [base.lat, base.lng + (index - (ids.length - 1) / 2) * 0.00004]))
  }
  sharedMarkerCache.set(locations, positions)
  return positions
}

function PlacePins({ locations, declutter, destinationId, focusedPlace, onSelect }) {
  const map = useMap()
  const [choices, setChoices] = useState(null)
  const positions = markerPositions(locations)
  const visible = declutter ? locations.filter(loc => loc.id === destinationId) : locations
  const point = loc => positions.get(loc.id) || [loc.lat, loc.lng]
  const select = loc => {
    setChoices(null)
    onSelect?.(loc)
  }

  function activate(event, loc) {
    // Keyboard activation already identifies a single named button. Pointer
    // taps can hit several pins even after spreading colocated departments.
    const tap = event.containerPoint
    if (!tap || event.originalEvent?.detail === 0 || loc.id === focusedPlace?.id) return select(loc)
    const nearby = visible.filter(place => {
      const delta = map.latLngToContainerPoint(point(place)).subtract(tap)
      return Math.abs(delta.x) <= 22 && Math.abs(delta.y) <= 22
    })
    if (nearby.length < 2) return select(loc)
    setChoices({ position: point(loc), places: nearby })
  }

  return <>
    {visible.map(loc => (
      <Marker key={loc.id} position={point(loc)}
        icon={markerIcon(loc.category, loc.id === destinationId)}
        title={displayLocationName(loc)}
        zIndexOffset={loc.id === focusedPlace?.id ? 1000 : 0}
        eventHandlers={{ click: event => activate(event, loc) }}
      >
        {loc.id === focusedPlace?.id && <Tooltip permanent direction="bottom">{displayLocationName(loc)}</Tooltip>}
      </Marker>
    ))}
    {choices && choices.places.every(loc => visible.includes(loc)) && (
      <Popup position={choices.position} closeButton={false} eventHandlers={{ remove: () => setChoices(null) }}>
        <div className="place-pin-choices" role="group" aria-label="Choose a place">
          {choices.places.map(loc => <button key={loc.id} type="button" onClick={() => select(loc)}>
            {displayLocationName(loc)}
          </button>)}
        </div>
      </Popup>
    )}
  </>
}

function markerIcon(category, isDestination) {
  const color = CATEGORY_META[categoryKey(category)]?.color || '#6B7280'

  if (isDestination) {
    return L.divIcon({
      className: '',
      html: `<div style="position:relative;left:6px;top:2px;width:32px;height:40px">
        <div style="position:absolute;left:50%;bottom:1px;
          width:18px;height:18px;border-radius:50%;
          transform:translateX(-50%);
          background:${color};opacity:0.28;
          animation:dest-pulse 2.2s ease-out infinite"></div>
        <svg width="32" height="40" viewBox="0 0 32 40" xmlns="http://www.w3.org/2000/svg"
          style="position:relative">
        <defs>
          <filter id="pin-shadow" x="-30%" y="-10%" width="160%" height="140%">
            <feDropShadow dx="0" dy="3" stdDeviation="3" flood-color="rgba(0,0,0,0.35)"/>
          </filter>
        </defs>
        <g filter="url(#pin-shadow)">
          <path d="M16 2C9.4 2 4 7.4 4 14c0 8.4 12 24.5 12 24.5S28 22.4 28 14C28 7.4 22.6 2 16 2z"
            fill="${color}" stroke="white" stroke-width="2"/>
        </g>
        <circle cx="16" cy="14" r="5.5" fill="white" opacity="0.95"/>
        </svg>
      </div>`,
      iconSize: [44, 44],
      iconAnchor: [22, 42],
    })
  }

  const size = 14
  return L.divIcon({
    className: '',
    html: `<div style="position:absolute;inset:0;margin:auto;width:${size}px;height:${size}px;border-radius:50%;
      background:${color};border:2.5px solid #fff;
      box-shadow:0 1px 5px rgba(0,0,0,0.35);"></div>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  })
}

// ─────────────────────────────────────────────────────────────────────────────
//  Premium user location marker  (Google Maps–inspired, not a copy)
//
//  Phase 4.2.6, Priority 3 — rebuilt as an IMPERATIVE Leaflet marker
//  instead of a React-managed <Marker icon={...}> that regenerated a
//  brand-new divIcon (with the heading baked directly into the SVG's
//  rotate transform) on every single heading/position update. A freshly
//  recreated DOM node has no "previous state" for a CSS transition to
//  animate from, so despite already having reasonable visuals, the old
//  marker could only ever SNAP between positions and rotations — it could
//  never actually move or turn smoothly, however good the artwork was.
//
//  This version keeps ONE stable DOM node per visual mode (acquiring /
//  browse dot / nav puck) and mutates it in place:
//   - position updates go through Leaflet's normal setLatLng (same DOM
//     node → its own translate3d transform can be CSS-transitioned)
//   - rotation updates mutate an INNER wrapper div directly, completely
//     separate from Leaflet's own position transform, so the two can
//     never fight over the same CSS property
//   - both apply the same wraparound-jump guard as the map's own bearing
//     (see applyBearingRaw above) so crossing 0°/360° doesn't spin the
//     long way around
// ─────────────────────────────────────────────────────────────────────────────

function userMarkerHtml(mode) {
  if (mode === 'acquiring') {
    return `<div class="user-marker-rotate" style="width:26px;height:26px;position:relative">
      <div style="position:absolute;inset:0;border-radius:50%;
        background:rgba(217,119,6,0.2);animation:gps-pulse 1.8s ease-out infinite"></div>
      <div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);
        width:16px;height:16px;border-radius:50%;
        background:#D97706;border:3px solid #fff;
        box-shadow:0 2px 8px rgba(217,119,6,0.55)"></div>
    </div>`
  }
  if (mode === 'puck') {
    // Navigation puck — rounded chevron + halo + soft directional glow.
    // Deliberately not a copy of Google Maps' cone: a single bold
    // arrowhead sitting proud of the dot, rather than a wide translucent
    // beam, so it reads clearly at a glance without looking derivative.
    const CX = 24, CY = 24
    // Design import (Claude Design "SSN Campus Navigator" mockup) — the
    // Active Navigation screen's user dot has a slow "breathing" halo
    // (gpsBreathe: scale 0.85<->1.15, opacity 0.5<->0.15) that this puck
    // never had. Placed as a sibling of the SVG below, inside the same
    // .user-marker-rotate wrapper 'dot'/'acquiring' already use for their
    // own gps-pulse halo — that wrapper's JS-driven rotation only ever
    // writes an inline `transform: rotate()` on ITSELF, never touching a
    // child element's own animation, so this can't conflict with heading
    // rotation. Positioned to sit behind the puck's r:13 white halo.
    return `<div class="user-marker-rotate" style="width:48px;height:48px;position:relative">
      <div style="position:absolute;left:50%;top:50%;width:26px;height:26px;margin:-13px;
        border-radius:50%;background:rgba(66,133,244,0.35);
        animation:gps-breathe 2.2s ease-in-out infinite"></div>
      <svg width="48" height="48" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" style="overflow:visible">
        <defs>
          <filter id="u-shadow" x="-50%" y="-50%" width="200%" height="200%">
            <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="rgba(37,99,235,0.45)"/>
          </filter>
        </defs>
        <!-- soft directional glow -->
        <path d="M ${CX} 3 L ${CX - 13} ${CY + 8} Q ${CX} ${CY - 6} ${CX + 13} ${CY + 8} Z"
          fill="rgba(66,133,244,0.20)"/>
        <!-- white halo for contrast against any tile colour -->
        <circle cx="${CX}" cy="${CY}" r="13" fill="white" filter="url(#u-shadow)"/>
        <!-- main puck body -->
        <circle cx="${CX}" cy="${CY}" r="11" fill="#4285F4"/>
        <circle cx="${CX}" cy="${CY - 3.5}" r="3.5" fill="rgba(255,255,255,0.4)"/>
        <!-- bold forward-facing chevron, sitting proud above the puck -->
        <path d="M ${CX} -2 L ${CX - 6} ${CY - 13} L ${CX} ${CY - 9} L ${CX + 6} ${CY - 13} Z"
          fill="#FFFFFF" stroke="#4285F4" stroke-width="1.5" stroke-linejoin="round"/>
      </svg>
    </div>`
  }
  // 'dot' — browse mode, not yet navigating
  return `<div class="user-marker-rotate" style="width:26px;height:26px;position:relative">
    <div style="position:absolute;inset:0;border-radius:50%;
      background:rgba(66,133,244,0.20);animation:gps-pulse 1.8s ease-out infinite"></div>
    <div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);
      width:16px;height:16px;border-radius:50%;
      background:#4285F4;border:3px solid #fff;
      box-shadow:0 2px 8px rgba(66,133,244,0.5)"></div>
  </div>`
}

function UserLocationMarker({ position, acquiring, heading }) {
  const map = useMap()
  const markerRef = useRef(null)
  const modeRef = useRef(null)
  const lastHeadingRef = useRef(0)

  const mode = acquiring ? 'acquiring' : (heading != null ? 'puck' : 'dot')

  // Create (or replace) the marker only when switching between the 3
  // discrete visual modes — NOT on every position/heading tick. Keeping
  // the DOM node stable across those ticks is what makes CSS transitions
  // able to animate at all (a brand-new node has no prior state to
  // animate from).
  useEffect(() => {
    if (!position || !map) return
    if (modeRef.current === mode && markerRef.current) return
    if (markerRef.current) markerRef.current.remove()
    const size = mode === 'puck' ? 48 : 26
    const icon = L.divIcon({
      className: 'user-marker-icon',
      html: userMarkerHtml(mode),
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    })
    markerRef.current = L.marker([position.lat, position.lng], {
      icon, zIndexOffset: 1000, interactive: false, keyboard: false,
    }).addTo(map)
    modeRef.current = mode
    lastHeadingRef.current = heading ?? 0
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, mode, !!position])

  // Position — Leaflet's own translate3d transform on this same node;
  // .user-marker-icon's CSS transition (index.css) is what turns this
  // into a glide instead of a snap.
  useEffect(() => {
    if (markerRef.current && position) {
      markerRef.current.setLatLng([position.lat, position.lng])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally depends on the primitive lat/lng, not the `position` object identity (a fresh object every render would defeat this)
  }, [position?.lat, position?.lng])

  // Rotation — mutate the inner wrapper directly, never Leaflet's own
  // position transform. Same wraparound-jump guard as applyBearingRaw.
  useEffect(() => {
    if (!markerRef.current || heading == null) return
    const el = markerRef.current.getElement()
    const rotateEl = el?.querySelector('.user-marker-rotate')
    if (!rotateEl) return
    const wrapped = ((heading % 360) + 360) % 360
    const rawJump = Math.abs(wrapped - lastHeadingRef.current)
    if (rawJump > 180) {
      rotateEl.style.transition = 'none'
      void rotateEl.offsetHeight // force reflow before re-enabling
      requestAnimationFrame(() => { rotateEl.style.transition = '' })
    }
    lastHeadingRef.current = wrapped
    rotateEl.style.transform = `rotate(${heading}deg)`
  }, [heading])

  useEffect(() => () => { markerRef.current?.remove() }, [map])

  return null
}

// ─────────────────────────────────────────────────────────────────────────────
//  NavigationController — heading-up rotation + camera + smart zoom
// ─────────────────────────────────────────────────────────────────────────────

const ZOOM_WALK   = 17      // default walking zoom
const ZOOM_CLOSE  = campusMapOptions.maxZoom // near turn or destination
const TURN_ZOOM_M = 50     // metres to turn → trigger close zoom
const DEST_ZOOM_M = 80     // metres to dest → trigger close zoom
const EARTH_R     = 6371000

function NavigationController({
  heading,          // smoothed map-rotation heading (degrees, null = no compass)
  headingUp,        // boolean — heading-up mode active
  followUser,       // boolean — camera should track user
  dynamicZoom = true, // Priority 1 (Phase 4.2.4) — gate the smart-zoom effect below
  userPosition,     // {lat, lng} or null
  remainingDist,    // metres remaining to destination
  nextTurnDist,     // metres to the next turn
  recalcVersion,    // increments whenever route is recalculated
  routePath,        // full route path (for fit-bounds after reroute)
  onRotationChange, // callback(degrees) — informs parent of current bearing
  onToggleHeadingUp, // Priority 1 (Phase 4.3): callback — flips headingUp, wired to the native Leaflet button
  headingMode = 'native', // Priority 1 (Phase 4.5): 'native' (default) or 'smart'
}) {
  const map = useMap()
  const lastPosRef    = useRef(null)
  const zoomTimerRef  = useRef(null)
  const fitTimerRef   = useRef(null)
  const prevRecalcRef = useRef(recalcVersion ?? 0)

  // Root-cause fix (post-4A): `map.remove()` (called by MapContainer's own
  // unmount effect) sets `_mapPane` to null among other teardown steps, but
  // doesn't synchronously cancel everything leaflet-rotate has scheduled —
  // notably its GridLayer patch throttles tile repositioning off the
  // map's 'rotate' event. If anything here calls `map.setBearing()` (which
  // fires 'rotate') during or near unmount, that throttled tile callback
  // can fire AFTER the map/tiles are gone, reading a removed tile's
  // internal position field and throwing — which, because it happens
  // inside a React effect, takes the whole tree down via the nearest
  // error boundary instead of staying a contained map-internal error.
  // `isMapAlive()` is the standard Leaflet idiom for "has .remove() been
  // called on this instance" and guards every map mutation below.
  const isMapAlive = useCallback(() => !!map && !!map._mapPane, [map])

  // ── Native Heading-Up button bridge (Priority 1, Phase 4.3) ─────────
  // Bridges React's headingUp state + toggle handler onto the map
  // instance itself so the monkey-patched L.Control.Rotate (top of this
  // file) can read/call them without needing its own React tree — the
  // control is native Leaflet DOM, added via addInitHook, entirely
  // outside React's render output. A ref keeps the toggle callback
  // fresh across renders without re-running the mount effect below.
  //
  // Bug fix: the ref write used to happen directly in the render body
  // (`onToggleHeadingUpRef.current = onToggleHeadingUp` with no
  // useEffect wrapper) — mutating a ref during render violates React's
  // rules (renders must stay pure) and is a hard error under this
  // project's eslint-plugin-react-hooks config ("Cannot access refs
  // during render"). Moved into its own effect, same pattern already
  // used for onDragRef further down this file.
  const onToggleHeadingUpRef = useRef(onToggleHeadingUp)
  useEffect(() => { onToggleHeadingUpRef.current = onToggleHeadingUp }, [onToggleHeadingUp])

  // Bug fix (compass needle frozen in Native mode — the default mode):
  // Native mode's setBearing wrapper below is created once per patch
  // lifecycle and closes over whatever it captures at that moment, so it
  // needs the same stale-closure-avoidance ref pattern as the toggle
  // bridge above rather than reading the `onRotationChange` prop directly.
  const onRotationChangeRef = useRef(onRotationChange)
  useEffect(() => { onRotationChangeRef.current = onRotationChange }, [onRotationChange])

  // `map` (from useMap()) is a Leaflet instance, not React-managed state —
  // Leaflet's entire API is imperative mutation of the instance
  // (map.setView(), map.on(), map.setBearing(), etc.), so this lint
  // rule's hook-purity assumption doesn't hold for it. Every `map.xxx =`
  // assignment between here and the matching eslint-enable below is this
  // same, deliberate pattern: bridging React state onto the map instance
  // for native Leaflet DOM/controls to read, or wrapping one of Leaflet's
  // own methods at a single documented choke point. Scoped to exactly the
  // block that needs it rather than disabled file- or project-wide.
  /* eslint-disable react-hooks/immutability */
  useEffect(() => {
    if (!map) return
    map._headingUpToggle = () => onToggleHeadingUpRef.current?.()
    return () => { if (map._headingUpToggle) map._headingUpToggle = null }
  }, [map])
  useEffect(() => {
    if (!isMapAlive()) return
    map._headingUpActive = headingUp
    map.rotateControl?._restyle?.()
  }, [map, isMapAlive, headingUp])
  /* eslint-enable react-hooks/immutability */

  // ── Helper: set bearing + notify parent ────────────────────────────
  const applyBearingRaw = useCallback((deg) => {
    // Root cause of the "reversed orientation" bug: `deg` here is a
    // standard compass-style heading — 0=North, increasing CLOCKWISE
    // (E=90, S=180, W=270) — the same convention used everywhere else in
    // this app (marker rotation, NavCompass needle, useNavCamera). But
    // leaflet-rotate's OWN setBearing() uses the OPPOSITE convention
    // internally (increasing counter-clockwise) — confirmed directly from
    // its bundled CompassBearing handler (node_modules/leaflet-rotate/src/
    // map/handler/CompassBearing.js), which explicitly does
    // `angle = 360 - angle` to convert a standard (iOS webkitCompassHeading)
    // compass reading into what it then passes to setBearing(). Passing a
    // plain compass heading straight into setBearing() without that same
    // conversion rotates the map exactly backwards — e.g. facing East
    // visually put East at the BOTTOM of the screen instead of the top.
    // We do the identical `360 - deg` conversion here, at the single choke
    // point where the Leaflet API is actually called, so every other
    // consumer of a heading value in this app can keep using plain,
    // unambiguous compass degrees — only this one call site needs to know
    // about leaflet-rotate's inverted convention.
    map.setBearing(360 - deg)
    onRotationChange?.(deg)
  }, [map, onRotationChange])

  const applyBearing = useCallback((deg) => {
    if (!isMapAlive() || !map._rotate) return
    applyBearingRaw(deg)
  }, [map, isMapAlive, applyBearingRaw])

  const resetBearing = useCallback(() => {
    if (!isMapAlive() || !map._rotate) return
    applyBearingRaw(0)
  }, [map, isMapAlive, applyBearingRaw])

  // ── Heading-up rotation (Smart mode) ────────────────────────────────
  // headingUp=false → always reset to North
  // headingUp=true + !followUser → PAUSE at current bearing (user is panning)
  // headingUp=true + followUser + heading available → rotate to heading
  //
  // Priority 2 (Phase 4.4) — this whole effect is Smart mode's rotation
  // logic. In Native mode, leaflet-rotate's own compassBearing handler
  // (enabled below) calls map.setBearing() directly off raw device
  // orientation — so this effect must not also call applyBearing/
  // resetBearing, or the two would fight over the same map.setBearing()
  // call every frame. "if (!headingUp) resetBearing()" still needs to run
  // in Native mode too (so turning Heading-Up off snaps back to North the
  // same way in both modes) — that half is handled by the compassBearing
  // effect below instead, since it already owns the "headingUp just went
  // false" transition for Native mode.
  useEffect(() => {
    if (headingMode === 'native') return
    if (!headingUp) {
      resetBearing()
      return
    }
    if (!followUser || heading == null) return   // pause — keep current bearing
    applyBearing(heading)
  }, [heading, headingUp, followUser, applyBearing, resetBearing, headingMode])

  // ── Heading-up rotation (Native Leaflet mode — default) ─────────────
  // Priority 1 (Phase 4.5) — hands rotation to leaflet-rotate's own
  // L.Map.CompassBearing handler (node_modules/leaflet-rotate/src/map/
  // handler/CompassBearing.js) instead of our commit/confidence/cooldown
  // pipeline: raw DeviceOrientationEvent samples, ~100ms throttle, and it
  // calls map.setBearing() itself — so nothing here ever calls
  // applyBearing while this is enabled. This IS the code path Smart mode
  // was originally built to avoid (see the L.Control.Rotate override
  // comment near the top of this file): CompassBearing on its own has no
  // dead-zone, so stationary magnetometer noise (~1-3°) reaches
  // setBearing() every throttle tick.
  //
  // Per the spec, the only optimizations allowed here are ones that don't
  // "significantly change the native behaviour" — no confidence windows,
  // no GPS-course fusion, no cooldowns, same ~100ms native cadence. So
  // instead of replacing CompassBearing, we wrap the single choke point
  // it calls through — map.setBearing() itself — with a continuous
  // adaptive-gain filter (see below) that damps small/continuous deltas
  // (noise, wrist wobble, walking sway) while passing a genuine turn
  // through immediately. The wrapper is installed only while Native mode
  // + headingUp are both active, and fully restored the instant either
  // turns off, so Smart mode's own direct map.setBearing() calls
  // (applyBearingRaw) are never touched by it.
  //
  // Same Leaflet-instance false positive as the toggle-bridge block
  // above: this whole effect's job IS wrapping/restoring one of
  // Leaflet's own instance methods (map.setBearing) and flagging
  // instance/control state (map._nativeBearingPatched,
  // map.compassBearing.enable()/disable()) — imperative by design, not
  // React state that render should own.
  /* eslint-disable react-hooks/immutability */
  useEffect(() => {
    if (!isMapAlive() || !map.compassBearing) return
    const wantNative = headingMode === 'native' && headingUp

    if (wantNative) {
      if (!map._nativeBearingPatched) {
        const originalSetBearing = map.setBearing.bind(map)
        // Phase 4.6 — the previous version used a hard dead-zone: deltas
        // under 1.5° were dropped entirely (no state change at all). That
        // works for pure noise around a fixed heading, but while actually
        // walking the true heading drifts continuously in small steps
        // (gait sway, a gently curving path) — each individual ~100ms
        // sample can easily be under 1.5°, so the old code kept discarding
        // them against a stale baseline until the accumulated drift
        // finally cleared the threshold in one go, then jumped. That
        // stair-step-then-jump pattern is what read as "jittery" on a
        // real device, not smooth. Fixed by never fully freezing: every
        // sample above the sensor noise floor now commits, just with a
        // gain that depends on its size — small deltas get heavily damped
        // (continuous smooth follow, no discrete jump), a single-sample
        // delta big enough to only be a genuine turn passes through at
        // full gain immediately. Still just reshaping the one native
        // setBearing() call — same ~100ms cadence, no multi-sample memory,
        // no confidence window, no cooldown timer.
        const NOISE_FLOOR_DEG = 0.5   // below this: true sensor quantization noise, ignore
        const TURN_DEG        = 12    // a single ~100ms-tick jump this big can only be a real turn
        const SLOW_GAIN        = 0.12  // damping applied to small/continuous deltas (wrist wobble, gait sway)
        // Bug fix — compass needle frozen in Native mode (the default
        // mode new users start in): this wrapper is the single choke
        // point Native mode's rotation actually flows through (leaflet-
        // rotate's own CompassBearing handler calls map.setBearing()
        // directly, bypassing applyBearingRaw entirely — see the big
        // comment above), but it never told the parent the bearing had
        // changed. onRotationChange (→ Home.jsx's setCurrentBearing →
        // NavCompass's mapHeading prop) was only ever wired into Smart
        // mode's applyBearingRaw, so the decorative compass needle
        // silently stayed pinned at its initial value for every user on
        // Native mode — i.e. everyone who hadn't manually switched to
        // Smart in settings, since 'native' is the default. Map rotation
        // itself was never affected (leaflet-rotate handled that fine on
        // its own); only the separate needle overlay was stuck. Fixed by
        // notifying through the same ref-bridged callback Smart mode
        // uses, converting back out of leaflet-rotate's inverted bearing
        // convention to the plain compass degrees every other consumer
        // in this app expects (the exact inverse of applyBearingRaw's
        // own `360 - deg` conversion, documented above).
        const notifyRotation = (internalBearing) => {
          onRotationChangeRef.current?.(((360 - internalBearing) % 360 + 360) % 360)
        }
        let smoothed = null
        map.setBearing = (theta) => {
          const wrapped = ((theta % 360) + 360) % 360
          if (smoothed == null) {
            smoothed = wrapped
            originalSetBearing(wrapped)
            notifyRotation(wrapped)
            return
          }
          let delta = wrapped - smoothed
          if (delta > 180) delta -= 360
          if (delta < -180) delta += 360
          const absDelta = Math.abs(delta)
          if (absDelta < NOISE_FLOOR_DEG) return // genuinely negligible — no-op
          const gain = absDelta >= TURN_DEG ? 1 : SLOW_GAIN
          smoothed = (((smoothed + delta * gain) % 360) + 360) % 360

          originalSetBearing(smoothed)
          notifyRotation(smoothed)
        }
        map._nativeBearingPatched = true
        map._nativeBearingRestore = () => {
          map.setBearing = originalSetBearing
          map._nativeBearingPatched = false
          map._nativeBearingRestore = null
        }
      }
      if (!map.compassBearing.enabled()) map.compassBearing.enable()
    } else {
      if (map.compassBearing.enabled()) map.compassBearing.disable()
      map._nativeBearingRestore?.() // undo the wrapper before any direct setBearing call below
      if (!headingUp) resetBearing() // mirrors Smart mode's "headingUp off → North" behaviour
    }
  }, [map, isMapAlive, headingMode, headingUp, resetBearing])

  // Belt-and-braces: if this instance unmounts (nav session ends) while
  // Native mode's raw listener (and/or its setBearing wrapper) is still
  // attached, detach both explicitly rather than relying only on
  // leaflet-rotate's own teardown ordering. Same Leaflet-instance
  // disable scope as above — this is its cleanup counterpart.
  useEffect(() => {
    return () => {
      if (map?._mapPane && map.compassBearing?.enabled()) map.compassBearing.disable()
      map?._nativeBearingRestore?.()
    }
  }, [map])
  /* eslint-enable react-hooks/immutability */

  // ── Camera follow + look-ahead (lower-third positioning) ───────────
  useEffect(() => {
    if (!followUser || !userPosition || !isMapAlive()) return

    const { lat, lng } = userPosition

    // Skip sub-metre position jitter
    const prev = lastPosRef.current
    if (prev &&
        Math.abs(prev.lat - lat) < 0.000004 &&
        Math.abs(prev.lng - lng) < 0.000004) return
    lastPosRef.current = { lat, lng }

    let targetLat = lat
    let targetLng = lng

    // In heading-up mode, offset camera centre "ahead" of the user so
    // that the user appears in the lower ~35% of the screen.
    if (headingUp && heading != null) {
      const zoom = map.getZoom()
      const size = map.getSize()
      // Metres per screen pixel at this zoom & latitude
      const mpx = (40075016.686 * Math.cos(lat * Math.PI / 180)) /
                  Math.pow(2, zoom + 8)
      // Look ahead ~22% of screen height worth of real-world distance
      const lookaheadM = size.y * 0.22 * mpx
      const hRad = (heading * Math.PI) / 180
      targetLat = lat + (Math.cos(hRad) * lookaheadM / EARTH_R) * (180 / Math.PI)
      targetLng = lng + (Math.sin(hRad) * lookaheadM / EARTH_R) *
                  (180 / Math.PI) / Math.cos(lat * Math.PI / 180)
    }

    map.panTo([targetLat, targetLng], {
      animate: true,
      duration: 0.65,
      easeLinearity: 0.5,
      noMoveStart: true,
    })
  }, [userPosition, followUser, headingUp, heading, map, isMapAlive])

  // ── Smart dynamic zoom ─────────────────────────────────────────────
  // Only changes near turns, near destination, or after rerouting.
  // Never oscillates — guarded by threshold + debounce.
  useEffect(() => {
    if (!followUser || !dynamicZoom || !isMapAlive()) return

    let target = ZOOM_WALK
    if      (remainingDist != null && remainingDist < DEST_ZOOM_M) target = ZOOM_CLOSE
    else if (nextTurnDist  != null && nextTurnDist  < TURN_ZOOM_M) target = ZOOM_CLOSE

    const current = map.getZoom()
    if (Math.abs(current - target) < 0.25) return   // already close enough

    if (zoomTimerRef.current) clearTimeout(zoomTimerRef.current)
    zoomTimerRef.current = setTimeout(() => {
      // Guard again: this fires after a 300ms delay, during which the
      // component may have unmounted (e.g. user navigated away).
      if (!isMapAlive()) return
      map.setZoom(target, { animate: true })
    }, 300)
  }, [remainingDist, nextTurnDist, followUser, dynamicZoom, map, isMapAlive])

  // ── Fit-bounds after route recalculation ──────────────────────────
  useEffect(() => {
    const rv = recalcVersion ?? 0
    if (rv <= 0 || rv === prevRecalcRef.current) return
    prevRecalcRef.current = rv
    if (!routePath?.length) return
    fitTimerRef.current = setTimeout(() => {
      if (!isMapAlive()) return
      try {
        const bounds = L.latLngBounds(routePath.map(p => [p.lat, p.lng]))
        map.fitBounds(bounds, { padding: [60, 80], animate: true })
      } catch { /* ignore edge-case bound errors */ }
    }, 600)
    return () => { if (fitTimerRef.current) clearTimeout(fitTimerRef.current) }
  }, [recalcVersion, routePath, map, isMapAlive])

  // ── Cleanup ────────────────────────────────────────────────────────
  // Deliberately does NOT call resetBearing()/setBearing() here. The map
  // is being torn down (MapContainer's own unmount effect calls
  // map.remove() right around this same point) — there is nothing to
  // visually "reset" on a map instance that's about to be destroyed, and
  // calling setBearing() this late is exactly what caused the crash
  // described above. Only timers need clearing.
  useEffect(() => {
    return () => {
      if (zoomTimerRef.current) clearTimeout(zoomTimerRef.current)
      if (fitTimerRef.current) clearTimeout(fitTimerRef.current)
    }
  }, [])

  return null
}

// ─────────────────────────────────────────────────────────────────────────────
//  Utility Leaflet sub-components (unchanged from original)
// ─────────────────────────────────────────────────────────────────────────────

function FitToRoute({ path, topInset, viewportHeight }) {
  const map = useMap()
  useEffect(() => {
    if (!viewportHeight || !(path?.length >= 2)) return
    const bounds = L.latLngBounds(path.map(p => [p.lat, p.lng]))
    if (topInset == null) {
      map.invalidateSize({ pan: false })
      map.fitBounds(bounds, { padding: [60, 60] })
      return
    }
    // Resizing can start a bounds-correction pan from the old center. Keep
    // that pan from restarting while fitBounds stops it and frames the route.
    const campusBounds = map.options.maxBounds
    if (campusBounds) map.setMaxBounds(null)
    try {
      map.invalidateSize({ pan: false })
      const padding = Math.max(4, Math.min(24, Math.floor(map.getSize().y / 6)))
      map.fitBounds(bounds, { padding: [24, padding], animate: false })
    } finally {
      if (campusBounds) map.setMaxBounds(campusBounds)
    }
  }, [path, map, topInset, viewportHeight])
  return null
}

function AutoResize() {
  const map = useMap()
  useEffect(() => {
    const obs = new ResizeObserver(() => map.invalidateSize())
    obs.observe(map.getContainer())
    return () => obs.disconnect()
  }, [map])
  return null
}

// Animated route-preview line ("marching ants" flowing toward the
// destination). The motion comes from the .route-preview-dash CSS
// animation (index.css) on the rendered <path>. react-leaflet applies
// pathOptions via Leaflet's setStyle(), which does not carry the
// `className` option onto the element, so the class is attached
// imperatively through the layer ref instead. Only mounted during route
// preview (the caller renders a plain static breadcrumb once navigating),
// so the animation is never on the active-navigation line.
function PreviewRouteLine({ positions }) {
  const layerRef = useRef(null)
  useEffect(() => {
    const el = layerRef.current?.getElement?.()
    if (el) el.classList.add('route-preview-dash')
  }, [])
  return (
    <Polyline
      ref={layerRef}
      positions={positions}
      pathOptions={{ color: '#6D28D9', weight: 6, opacity: 0.95, dashArray: '7, 9', lineCap: 'round', lineJoin: 'round' }}
    />
  )
}

function DetectDrag({ onDrag }) {
  const map = useMap()
  const onDragRef = useRef(onDrag)
  useEffect(() => { onDragRef.current = onDrag }, [onDrag])
  useEffect(() => {
    const handler = () => onDragRef.current?.()
    map.on('dragstart', handler)
    return () => map.off('dragstart', handler)
  }, [map])
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
//  MapView — main export
// ─────────────────────────────────────────────────────────────────────────────

export default function MapView({
  locations = [],
  destinationId,
  routePath,
  remainingPath,
  onSelect,
  center,
  focusedPlace,
  zoom = 17,
  userPosition,
  userAccuracy,
  acquiringGps,
  followUser,
  /** Priority 1 (Phase 4.2.4): Navigation Settings — Dynamic Zoom toggle */
  dynamicZoom = true,
  previewActive,
  previewTopInset,
  previewViewportHeight,
  /** Phase 4A: smoothed heading for the user marker arrow */
  userHeading = null,
  /** Phase 4A: heading used to rotate the map (slightly coarser threshold) */
  mapHeading = null,
  /** Phase 4A: true = heading-up mode; false = north-up */
  headingUp = false,
  /** Priority 1 (Phase 4.5): 'native' (default) or 'smart' —
      which system drives rotation while headingUp is true */
  headingMode = 'native',
  /** Phase 4A: metres to next turn (smart zoom) */
  nextTurnDist = null,
  /** Phase 4A: metres remaining (smart zoom / near-destination zoom) */
  remainingDist = null,
  /** Phase 4A: increments on reroute → triggers zoom-to-fit */
  recalcVersion = 0,
  /** Priority 6 (Phase 4.2.7): true during active navigation — hides every
      campus location marker except the active destination, so the map
      only shows destination + user + route + (nav instructions, drawn
      separately in the turn card) instead of every building pin. */
  declutter = false,
  /** Phase 14: called when user manually drags the map */
  onMapDrag,
  /** Phase 4A: called with current bearing in degrees */
  onRotationChange,
  /** Priority 1 (Phase 4.3): flips headingUp — wired to the native Leaflet button */
  onToggleHeadingUp,
}) {
  // Display only: when the walker is on a footpath 1-4 m beside our road line, draw the blue line
  // parallel to them instead of angling across to the road. Routing, distances and turns are untouched.
  const drawnPreview = useMemo(
    () => (routePath?.length >= 2 ? previewLine(routePath, userPosition, userAccuracy).map(p => [p.lat, p.lng]) : null),
    [routePath, userPosition, userAccuracy],
  )
  const drawnRemaining = useMemo(
    () => (remainingPath?.length >= 2 ? remainingLine(routePath, remainingPath, userPosition, userAccuracy).map(p => [p.lat, p.lng]) : null),
    [routePath, remainingPath, userPosition, userAccuracy],
  )
  return (
    <MapContainer
      ref={keepLeafletPinchZoom}
      center={focusedPlace ? [focusedPlace.lat, focusedPlace.lng] : center || CAMPUS_CENTER}
      zoom={zoom}
      {...campusMapOptions}
      style={{ height: '100%', width: '100%' }}
      zoomControl={true}
      /* leaflet-rotate: enable bearing/rotation support */
      rotate={true}
      bearing={0}
      touchRotate={false}      // disable pinch-to-rotate (use our programmatic API only)
      shiftKeyRotate={false}
      // Priority 1 (Phase 4.3) — this native control ("the mystery orange
      // button" from Phase 4.2.7) is now, deliberately, the ONLY
      // heading-up UI in the app — see the L.Control.Rotate.prototype
      // override near the top of this file for how its click/highlight
      // behaviour is fully replaced so it drives useNavCamera's smoothed
      // pipeline instead of the library's own raw compass-follow mode.
      // closeOnZeroBearing is turned off here so the button never
      // disappears mid-navigation just because the current bearing
      // happens to read exactly 0° — visibility is governed entirely by
      // our own nav-mode CSS instead (matching the old always-visible-
      // during-navigation HeadingUpToggle behaviour).
      rotateControl={{ closeOnZeroBearing: false }}
    >
      {/* Priority 2 (Phase 4.2.7, widened Phase 4.3) — root cause of the
          brief black-map flash during rapid rotation: Leaflet's default
          keepBuffer (2 rows/cols of tiles beyond the visible viewport) is
          sized for an AXIS-ALIGNED viewport. Once the map is rotated, the
          visible viewport's corners sweep out well past that default
          margin — so a fast rotation could briefly expose a tile-less
          (blank/black) gap at the edges before new tiles load in. A larger
          buffer keeps enough surrounding tiles already loaded that
          rotating into them is instant. Widened 6→8 for Phase 4.3: now
          that the native button drives useNavCamera's commit/cooldown
          pipeline instead of the library's raw per-sample compass-follow,
          rotation happens in fewer, larger jumps rather than a continuous
          stream of tiny ones — each jump sweeps a bit further per commit,
          so the buffer needed a little extra margin to match. Also
          structural: the raw follow mode (the actual source of "rapid
          phone rotation") is never entered any more at all — see the
          L.Control.Rotate override above — so this buffer is now a safety
          margin rather than the only line of defence. Allow tile level
          updates when a pinch reaches a new zoom level. If the gesture
          lands exactly on an integer zoom, Leaflet may not emit another
          zoom event after the gesture to switch the tile level. */}
      <CacheVisibleTilesAfterInstall />
      {focusedPlace && <FocusPlace place={focusedPlace} />}
      <TileLayer
        {...campusTileOptions}
        keepBuffer={8}
      />

      {/* Campus location markers — Priority 6: during active navigation,
          every marker except the destination is hidden so the map isn't
          competing with the turn card for attention. Browse/preview mode
          is unaffected (declutter=false). */}
      <PlacePins locations={locations} declutter={declutter}
        destinationId={destinationId} focusedPlace={focusedPlace} onSelect={onSelect} />

      {/* ── Route rendering ────────────────────────────────────────── */}

      {/* Full route ghost — shows the complete planned path.
          Priority 9 (Phase 4.2.5): two different jobs depending on state,
          so two different treatments:
           • PREVIEW (no remainingPath yet — nothing else is drawn) needs
             to be the primary, clearly-visible route on its own: a white
             casing underneath + a solid, high-contrast dotted violet line
             on top — Google Maps' own convention for a walking-route
             preview, and clearly distinct in both color and style from
             the solid blue line used once actually navigating.
           • ACTIVE NAV (remainingPath present) keeps the original subtle
             pale-gray treatment — here it's only a receding "already
             walked" breadcrumb behind the vivid live blue centerline
             below, and should stay in the background, not compete with it.

          Design import (Claude Design "SSN Campus Navigator" mockup) — the
          PREVIEW line there animates ("marching ants") toward the
          destination before Start Navigation is pressed. This is drawn by
          PreviewRouteLine (below), which attaches the .route-preview-dash
          CSS animation (index.css) imperatively via the Leaflet layer ref
          — NOT through pathOptions.className, because react-leaflet applies
          pathOptions with Leaflet's setStyle(), which handles
          color/weight/dashArray but silently ignores `className` (verified
          against the built app). Deliberately only the preview line moves:
          the ACTIVE NAV breadcrumb below is a plain static line, matching
          the mockup's own Active Navigation screen. */}
      {routePath?.length >= 2 && !remainingPath?.length && (
        <Polyline
          positions={drawnPreview}
          pathOptions={{
            color: '#FFFFFF',
            weight: 9,
            opacity: 0.85,
            lineCap: 'round',
            lineJoin: 'round',
          }}
        />
      )}
      {routePath?.length >= 2 && (
        remainingPath?.length
          ? (
            <Polyline
              positions={routePath.map(p => [p.lat, p.lng])}
              pathOptions={{ color: '#94A3B8', weight: 6, opacity: 0.38, lineCap: 'round', lineJoin: 'round' }}
            />
          )
          : (
            <PreviewRouteLine positions={drawnPreview} />
          )
      )}

      {/* Remaining route — subtle outer glow layer */}
      {remainingPath?.length >= 2 && (
        <Polyline
          positions={drawnRemaining}
          pathOptions={{
            color: '#1967D2',
            weight: 18,
            opacity: 0.14,
            lineCap: 'round',
            lineJoin: 'round',
          }}
        />
      )}

      {/* Remaining route — white casing (Google Maps style outline that
          gives the blue centreline definition against busy tile colours).
          Sits between the soft glow and the main line; purely cosmetic,
          does not touch routing/positions. */}
      {remainingPath?.length >= 2 && (
        <Polyline
          positions={drawnRemaining}
          pathOptions={{
            color: '#FFFFFF',
            weight: 11,
            opacity: 0.9,
            lineCap: 'round',
            lineJoin: 'round',
          }}
        />
      )}

      {/* Remaining route — main Google Maps blue line */}
      {remainingPath?.length >= 2 && (
        <Polyline
          positions={drawnRemaining}
          pathOptions={{
            color: '#4285F4',
            weight: 8,
            opacity: 1,
            lineCap: 'round',
            lineJoin: 'round',
          }}
        />
      )}

      {/* ── GPS accuracy circle ─────────────────────────────────────── */}
      {userPosition && userAccuracy > 8 && (
        <Circle
          center={userPosition}
          radius={Math.min(userAccuracy, 200)}
          pathOptions={{
            color: '#4285F4',
            fillColor: '#4285F4',
            fillOpacity: 0.07,
            weight: 1,
            opacity: 0.22,
            className: 'user-accuracy-circle',
          }}
        />
      )}

      {/* ── User position marker ────────────────────────────────────── */}
      {userPosition && (
        <UserLocationMarker
          position={{ lat: userPosition[0], lng: userPosition[1] }}
          acquiring={acquiringGps}
          heading={userHeading}
        />
      )}

      {/* ── Route preview fitting ───────────────────────────────────── */}
      {routePath?.length >= 2 && (previewActive ? previewTopInset != null : !userPosition) && (
        <FitToRoute path={routePath} topInset={previewTopInset} viewportHeight={previewViewportHeight} />
      )}

      {/* ── Navigation controller (camera / rotation / zoom) ────────── */}
      <NavigationController
        heading={mapHeading}
        headingUp={headingUp}
        headingMode={headingMode}
        followUser={followUser}
        dynamicZoom={dynamicZoom}
        userPosition={
          userPosition
            ? { lat: userPosition[0], lng: userPosition[1] }
            : null
        }
        remainingDist={remainingDist}
        nextTurnDist={nextTurnDist}
        recalcVersion={recalcVersion}
        routePath={routePath}
        onRotationChange={onRotationChange}
        onToggleHeadingUp={onToggleHeadingUp}
      />

      {/* ── Manual drag detection (Phase 14) ────────────────────────── */}
      {onMapDrag && <DetectDrag onDrag={onMapDrag} />}

      <AutoResize />
    </MapContainer>
  )
}
