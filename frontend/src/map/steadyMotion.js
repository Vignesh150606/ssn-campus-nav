/**
 * Corrections to Leaflet + leaflet-rotate so the map, route and walker dot stay
 * together while the walker pinches, zooms or turns. Call once, after
 * importing leaflet-rotate and before the first map is created.
 */
const TURN_MS = 200
// Below this the user dot barely moves, so it keeps its GPS glide.
const MARKER_SNAP_DEG = 3

export function installSteadyMotion(L) {
  if (L.Map.prototype._steadyMotion) return
  L.Map.prototype._steadyMotion = true

  // 1. During a pinch Leaflet only CSS-scales the vector layer. A compass turn
  //    or a route update in the same gesture resets that scale or reprojects
  //    one path, leaving the route far off the map until the fingers lift.
  //    Redraw the vector layer at the live zoom on every pinch frame instead.
  const scaleVectors = L.SVG.prototype._onZoom
  //    (`map.touchZoom` is not the active handler here, so use the event flag.)
  L.SVG.include({
    _onZoom(event) {
      if (event?.pinch) this._reset()
      else scaleVectors.call(this)
    },
  })

  // 2. A CSS transition on the rotate pane eased tiles and route while markers
  //    (a separate pane) jumped straight to the new bearing. Ease the bearing
  //    itself instead, so every pane is positioned from the same value on
  //    every frame.
  const turnNow = L.Map.prototype.setBearing
  L.Map.include({
    setBearing(theta) {
      cancelAnimationFrame(this._turnFrame)
      if (!this._rotate || !this._loaded || !this._mapPane) return turnNow.call(this, theta)

      const from = this.getBearing()
      const delta = ((theta - from) % 360 + 540) % 360 - 180 // shortest way round
      const classes = this._container.classList
      if (Math.abs(delta) >= MARKER_SNAP_DEG) classes.add('map-turning')

      const finish = () => {
        // One frame later, so restoring marker transitions cannot animate the last step.
        this._turnFrame = requestAnimationFrame(() => classes.remove('map-turning'))
      }
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        turnNow.call(this, theta)
        return finish()
      }

      const start = performance.now()
      const step = () => {
        if (!this._mapPane) return // map was removed mid-turn
        const t = Math.min(1, (performance.now() - start) / TURN_MS)
        turnNow.call(this, from + delta * (1 - (1 - t) ** 2))
        if (t < 1) this._turnFrame = requestAnimationFrame(step)
        else finish()
      }
      this._turnFrame = requestAnimationFrame(step)
    },
  })

  // 3. MapView keeps Leaflet's own pinch handler, which reads finger movement
  //    as if north were up, so pinching a rotated map threw the view sideways.
  //    Give it the touch points turned back by the live bearing; their spacing,
  //    and so the zoom, is unchanged. leaflet-rotate replaced L.Map.TouchZoom,
  //    so the handler is only reachable on each map.
  L.Map.addInitHook(function () {
    const pinch = this._handlers.find(handler => handler !== this.touchGestures && handler._onTouchMove)
    if (!this._rotate || !pinch) return
    const move = pinch._onTouchMove
    pinch._onTouchMove = function (event) {
      const map = this._map
      const read = map.mouseEventToContainerPoint
      const centre = this._centerPoint
      const back = -map.getBearing() * L.DomUtil.DEG_TO_RAD
      map.mouseEventToContainerPoint = touch => read.call(map, touch).subtract(centre).rotate(back).add(centre)
      try {
        move.call(this, event)
      } finally {
        delete map.mouseEventToContainerPoint
      }
    }
  })

  // 4. A +/- zoom, or the settle after a pinch, is a quarter-second CSS animation
  //    with Leaflet already holding the target zoom. A GPS fix in that window
  //    drew the route at the wrong scale, and the camera follow it started was
  //    thrown back when the zoom landed. Hold both until then: Leaflet redraws
  //    every path from its newest points on zoomend.
  const drawPath = L.SVG.prototype._updatePath
  L.SVG.include({
    _updatePath(layer) {
      if (!this._map?._animatingZoom) drawPath.call(this, layer)
    },
  })
  const slide = L.Map.prototype._tryAnimatedPan
  L.Map.include({
    _tryAnimatedPan(center, options) {
      if (!this._animatingZoom) return slide.call(this, center, options)
      const alreadyWaiting = !!this._heldPan
      this._heldPan = [center, options] // only the newest follow matters
      if (!alreadyWaiting) {
        this.once('zoomend', () => {
          const held = this._heldPan
          this._heldPan = null
          if (this._mapPane) this.panTo(...held)
        })
      }
      return true
    },
  })

  // 5. The walker dot glides between GPS fixes. That glide has to stop while
  //    fingers pinch, but on an animated zoom the dot must share Leaflet's own
  //    animation, or it jumps ahead of the map.
  L.Map.addInitHook(function () {
    const glide = transition => {
      for (const dot of this._container.getElementsByClassName('user-marker-icon')) dot.style.transition = transition
    }
    this.on('zoomstart', () => glide('none'))
    this.on('zoomanim zoomend', () => glide(''))
  })

  // Leaflet sorts its drag limits even when the viewport is larger than
  // maxBounds. That makes an inverted range temporarily pannable, and the
  // moveend bounds check then slides the view back to its midpoint.
  L.Map.addInitHook(function () {
    this.on('dragstart', () => {
      const bounds = this.options.maxBounds
      const limit = this.dragging?._offsetLimit
      if (!bounds || !limit || this.options.maxBoundsViscosity !== 1) return
      // Treat tiny compass residue on either side of north as north-up.
      const bearing = this._rotate ? this.getBearing() : 0
      const fromNorth = Math.abs(((bearing + 180) % 360) - 180)
      if (fromNorth > 0.5) return

      const start = this.project(bounds.getNorthWest())
      const end = this.project(bounds.getSouthEast())
      const viewport = this.getSize()
      for (const axis of ['x', 'y']) {
        if (viewport[axis] >= end[axis] - start[axis]) {
          limit.min[axis] = limit.max[axis] = Math.round((limit.min[axis] + limit.max[axis]) / 2)
        }
      }
    })
  })
}
