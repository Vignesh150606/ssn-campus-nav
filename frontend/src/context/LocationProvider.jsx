/**
 * LocationProvider — single source of truth for "where is the user" across
 * the whole app.
 *
 * This replaces the old `hooks/useUserLocation.js`. The public API it
 * exposes (position, accuracy, tracking, error, remainingPath, remainingDist,
 * liveEta, guidance, offRoute, start, stop, setRoute, clearRoute) is
 * unchanged from that hook, so production behaviour and every consuming
 * component (Home.jsx, MapView.jsx) work exactly as before.
 *
 * What's new is a second, parallel input source: simulated coordinates,
 * used by <DevLocationPanel />. Both the real GPS watcher and the simulated
 * source feed the *same* processPosition() pipeline below, so off-route
 * detection, ETA, remaining distance and arrival announcements behave
 * identically regardless of where the coordinates came from — there is no
 * separate "fake" copy of this logic to maintain or get out of sync.
 *
 * Dev mode itself (the panel, and the simulation controls below) is only
 * ever active when `devModeAvailable` is true: VITE_DEV_MODE=true, or the
 * app is running on localhost/127.0.0.1. It has no effect in a normal
 * production deployment.
 *
 * (The context object + useLocationContext() hook live in
 * LocationContext.js, not here, so this file only exports a component —
 * that keeps Vite's Fast Refresh happy.)
 */
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { LocationContext } from './LocationContext'
import { isAtDestination, pathLength, matchToPath, remainingPathFromMatch, destinationPoint, pointAtDistanceAlongPath } from '../utils/geo'
import { subscribe } from '../data/dataClient'
import { getRoadSegmentsSnapshot } from '../routing/clientRouting'
import { getRouteSync, getVisitorRouteSync, getRouteFromCoordsSync, isAwayFromCampus, MAX_GPS_JOIN_M } from '../api'
// TEMPORARY — see utils/rerouteDebug.js. Remove once the live-navigation
// "route through CSE Annexure" investigation concludes.
import { logRerouteEvent } from '../utils/rerouteDebug'

// Off-route detection — root-cause redesign.
//
// The old implementation compared deviation against a FIXED 15m/20m
// hysteresis band, regardless of how accurate the GPS fix itself was.
// Real-world testing on this campus recorded accuracy ranging from ±4m to
// ±52m — so a fixed ~20m band means an ordinary ±50m fix crosses it
// constantly on GPS noise alone, with nothing to do with the user actually
// leaving the route. That's the direct cause of the repeated "Off Route
// Detected" / oscillating-instruction reports: the flag was reacting to
// GPS quality, not to real deviation.
//
// The threshold now scales with the fix's own reported accuracy (clamped
// to a sane floor/ceiling), and — separately — a single noisy sample is no
// longer enough to flip the flag either way. OFF_ROUTE_CONFIRM_SAMPLES
// consecutive ticks past the relevant threshold are required before
// declaring off-route (or clearing it again), so brief jitter is absorbed
// and only a *sustained* deviation ever reaches the reroute logic — small
// drift → no reroute, real deviation → one reroute, matching how Google
// Maps' own off-route detection behaves.
const OFF_ROUTE_MIN_M = 20               // floor: never require less than this even with a perfect fix
const OFF_ROUTE_MAX_M = 60               // ceiling: never require more than this even with a very poor fix
const OFF_ROUTE_ACCURACY_FACTOR = 1.3    // enter-threshold ≈ accuracy_m × this, clamped to [MIN, MAX]
const OFF_ROUTE_CLEAR_RATIO = 0.65       // clear-threshold = enter-threshold × this (hysteresis band)
const OFF_ROUTE_CONFIRM_SAMPLES = 3      // consecutive accepted fixes required before flipping state
const AUTO_WALK_STEP_M = 15      // metres advanced per auto-walk tick
const AUTO_WALK_INTERVAL_MS = 1000
const OFF_ROUTE_TEST_DISTANCE_M = 80
// Ascending — deliberately checked tightest-first (see processPosition
// below) so a route that starts or reroutes already close to the
// destination announces the one milestone that's actually true, not the
// largest one in the old array order.
const DISTANCE_CALLOUT_THRESHOLDS_M = [50, 100, 200]
const DEFAULT_SIM_POSITION = { lat: 12.75137, lng: 80.204085 } // main-gate
const SIMULATED_ACCURACY_M = 5

/** Accuracy-scaled off-route "enter" threshold — see redesign note above. */
function offRouteEnterThresholdM(accuracyM) {
  const base = (typeof accuracyM === 'number' && accuracyM > 0) ? accuracyM * OFF_ROUTE_ACCURACY_FACTOR : OFF_ROUTE_MIN_M
  return Math.min(OFF_ROUTE_MAX_M, Math.max(OFF_ROUTE_MIN_M, base))
}

// --- Feature 1: automatic route recalculation ---
// ── GPS accuracy policy ──────────────────────────────────────────────────
// HARD_REJECT_M : any reading worse than this is thrown away entirely —
//   never updates position or accuracy state.  ±1000m means the browser
//   is still on cell-tower triangulation and has no idea where the user is.
const GPS_HARD_REJECT_M       = 1000
// SOFT_REPLACE_M : once we have a position with accuracy better than this,
//   we only replace it with a reading that is ALSO better than this AND
//   not significantly worse than the current best.
//   Prevents a good 12m fix being overwritten by a 500m "regression" reading.
const GPS_SOFT_REPLACE_M      = 150
// ACQUIRING_THRESHOLD_M : below this the dot turns green and route logic activates.
const GPS_ACCURACY_THRESHOLD_M = 50
// Priority 2 (Phase 4.7) — root cause of "marker starts in the wrong spot
// then slides to the right one": the very first fix of a session used to
// be displayed immediately even while still isAcquiring (i.e. coarser than
// GPS_ACCURACY_THRESHOLD_M) — often a WiFi/cell-tower estimate hundreds of
// metres off, corrected a few seconds later once real GPS locks on. That
// correction is exactly the reported jump. GPS_ACQUIRE_GRACE_MS bounds how
// long the first fix is withheld while waiting for a genuinely accurate
// one: long enough to cover a typical phone GPS lock (~1-5s with a warm
// almanac/ephemeris), short enough that a user with persistently poor
// signal (indoors, etc.) still sees a position rather than a blank map
// indefinitely — "maintain fast startup while avoiding incorrect initial
// positioning" from both ends.
const GPS_ACQUIRE_GRACE_MS = 6000

const RECALC_COOLDOWN_MS = 4000      // Phase 2: 3-5 second cooldown per spec
const RECALC_MIN_REMAINING_M = 15    // don't bother rerouting if basically already there

// Root cause + fix confirmed and reproduced against the real backend (see
// IMPLEMENTATION_PLAN.md Fix 2 / ROOT_CAUSE_REPORT.md Q7): route-continuity
// stickiness (lastSnappedNodeRef, below) previously had no mid-session
// reset — whichever node the *first* reroute of a session happened to snap
// to was sent back as `prefer_node` on every subsequent reroute for the
// rest of that session, even once GPS accuracy improved dramatically
// afterward. Reproduced end-to-end: a single poor-accuracy (~30m) first
// fix near IT Block/CSE Annexure locked onto the wrong node for an entire
// simulated walk, despite every later fix reporting a good ~15m accuracy.
// Fix: only honour the sticky preference when the current fix isn't
// decisively more accurate than whichever fix originally set it — once a
// meaningfully better fix arrives, drop the hint and let the backend
// re-decide from scratch with that better information, instead of
// re-litigating on every tick's tiny jitter (which would just reintroduce
// the flip-flopping stickiness exists to prevent).
const STICKY_ACCURACY_IMPROVEMENT_TO_RESET_M = 10

// Priority 2 (Phase 4.2.4) — Geolocation's `coords.heading` (course over
// ground) is only meaningful once you're actually moving; standing still
// it's frequently null or wildly noisy. ~1.1 m/s is a slow-walk pace —
// comfortably below normal walking speed (~1.4 m/s) so it engages
// promptly on setting off, but well above GPS jitter noise while
// stationary (a stationary phone can show spurious "drift" of a few
// cm/s between fixes, never sustained above this).
const GPS_COURSE_MIN_SPEED_MS = 1.1

function isDevModeAvailable() {
  if (import.meta.env.VITE_DEV_MODE === 'true') return true
  if (typeof window !== 'undefined') {
    const host = window.location.hostname
    if (host === 'localhost' || host === '127.0.0.1') return true
  }
  return false
}

export function LocationProvider({ children }) {
  // --- Public, pre-existing state (unchanged shape from useUserLocation) ---
  const [position, setPosition]           = useState(null)
  const [accuracy, setAccuracy]            = useState(null)
  // Priority 2 (Phase 4.2.4) — Geolocation API's own speed/course-over-
  // ground, previously read from watchPosition() but discarded entirely.
  // useNavCamera prefers `gpsCourse` over the magnetometer while walking
  // (far more stable at walking pace than a phone's compass), falling
  // back to the compass when stationary or course is unavailable.
  const [speed, setSpeed]                 = useState(null)   // m/s, null = unknown
  const [gpsCourse, setGpsCourse]         = useState(null)   // degrees 0-360, null = not moving fast enough to trust it
  const [acquiringGps, setAcquiringGps]     = useState(false) // true until first accurate fix
  const [tracking, setTracking]            = useState(false)
  const [error, setError]                  = useState(null)
  // Priority 11 (Phase 4.2.7): distinguishes "permission denied" from any
  // other GPS error (timeout, position unavailable, etc.) so the UI can
  // show a specific, actionable prompt instead of a generic error string.
  const [permissionDenied, setPermissionDenied] = useState(false)
  const [remainingPath, setRemainingPath]  = useState(null)
  const [remainingDist, setRemainingDist]  = useState(null)
  const [liveEta, setLiveEta]              = useState(null)
  const [guidance, setGuidance]            = useState(null)
  const guidanceTimer = useRef(null)
  const showGuidance = useCallback((message, duration) => {
    clearTimeout(guidanceTimer.current)
    setGuidance(message)
    guidanceTimer.current = duration ? setTimeout(() => setGuidance(null), duration) : null
  }, [])
  const [offRoute, setOffRoute]            = useState(false)
  const [hasRoute, setHasRoute]            = useState(false)

  // --- Feature 1: automatic recalculation state ---
  // fullPath/fullDistance/fullEta mirror routeRef.current — the *current*
  // full route (not the remaining slice). They start out equal to whatever
  // was passed to setRoute(), and are replaced wholesale whenever a
  // recalculation succeeds, so any consumer (e.g. Home.jsx's background
  // route line) that wants "the route as it stands right now" can read
  // these instead of keeping its own now-stale copy of the original path.
  const [fullPath, setFullPath]           = useState(null)
  const [fullDistance, setFullDistance]   = useState(null)
  const [fullEta, setFullEta]             = useState(null)
  const [recalculating, setRecalculating] = useState(false)
  const [recalcVersion, setRecalcVersion] = useState(0)
  const [closureStop, setClosureStop] = useState(null)
  const [activeDestination, setActiveDestination] = useState(null) // state mirror of destRef, safe to read during render

  // --- Dev-mode-only state ---
  const [useSimulatedGPS, setUseSimulatedGPS] = useState(false)
  const [simPosition, setSimPosition]         = useState(null)
  const [autoWalking, setAutoWalking]         = useState(false)
  const devModeAvailable = isDevModeAvailable()

  const watchId         = useRef(null)
  const routeRef         = useRef(null)  // full path for the current route
  const destRef           = useRef(null) // {lat,lng,id} of current destination
  const announced        = useRef(new Set())
  const autoWalkTimer    = useRef(null)
  const walkedMetersRef  = useRef(0)
  const simPositionRef   = useRef(null)  // mirrors simPosition for sync reads
  const lastRecalcAtRef  = useRef(0)     // Date.now() of the last reroute attempt (cooldown)
  // The walkway node the most recent reroute snapped to (see main.py's
  // route response `snapped_to`) — fed back into the next reroute request
  // as `prefer_node` so it doesn't flip to a different, similarly-costed
  // branch on GPS noise alone. Reset to null whenever a route starts or
  // ends, so a fresh navigation never inherits a stale hint from a
  // previous one. See utils/router.py _nearest_node's docstring (the
  // "route-continuity stickiness" section) for the bug this fixes.
  const lastSnappedNodeRef = useRef(null)
  // The accuracy_m of the fix that produced the CURRENT lastSnappedNodeRef
  // value — not the accuracy of the latest tick. Compared against each new
  // fix's accuracy to decide whether the sticky preference is still
  // trustworthy or should be dropped in favour of a fresh, unbiased pick
  // (see STICKY_ACCURACY_IMPROVEMENT_TO_RESET_M above). Reset in lockstep
  // with lastSnappedNodeRef everywhere that's reset to null.
  const lastSnappedAccuracyRef = useRef(null)
  // Segment index (into routeRef.current) that the previous GPS tick's
  // map-match landed on — fed back into matchToPath() so each new tick
  // only searches a small window around it instead of the whole route.
  // Reset to null (full-path search) whenever the route itself changes:
  // a fresh setRoute()/clearRoute() call, or a successful reroute (new
  // path = old segment indices are meaningless). See utils/geo.js
  // matchToPath()'s docstring for why this window is what keeps the
  // matched position — and therefore remainingPath, ETA, and the upcoming
  // turn — from jumping to an unrelated part of the route on GPS noise.
  const lastMatchIndexRef = useRef(null)
  // Consecutive-sample counters for the off-route hysteresis debounce
  // (see OFF_ROUTE_CONFIRM_SAMPLES above): offStreakRef counts ticks in a
  // row past the enter-threshold while on-route, onStreakRef counts ticks
  // in a row back within the clear-threshold while off-route. Whichever
  // one reaches the confirm count flips offRouteRef and resets both.
  const offStreakRef = useRef(0)
  const onStreakRef  = useRef(0)
  // Mirrors `offRoute` state for synchronous reads inside processPosition,
  // which is a stable useCallback (deps: [maybeRecalculate]) — reading the
  // `offRoute` state variable directly there would close over a stale
  // value instead of the current one, since recreating processPosition on
  // every offRoute change would also cascade into recreating
  // startRealWatch/start/etc. Kept in sync everywhere setOffRoute(...) is
  // called.
  const offRouteRef      = useRef(false)
  // Latches true once accuracy < GPS_ACCURACY_THRESHOLD_M. Never resets mid-session
  // so a temporary accuracy dip doesn't re-enter "acquiring" and suppress off-route detection.
  const goodFixReceivedRef  = useRef(false)
  // Tracks the best accuracy value seen this session (lower = better).
  // Used to reject readings that are much worse than what we already have.
  const bestAccuracyRef     = useRef(null)
  // Timestamp of the last accepted GPS fix — used to detect stale positions.
  const lastPositionAtRef   = useRef(null)
  const pendingArrivalRef   = useRef(false)
  // Priority 2 (Phase 4.7): deadline (Date.now()-based) until which the
  // very first fix of a session is withheld from display if it's still
  // "acquiring" — see GPS_ACQUIRE_GRACE_MS above. null means no grace
  // window is active (e.g. simulated GPS, or before tracking has started),
  // which is treated as "already expired" so nothing is ever blocked by
  // default — ungated is the original/fail-open behaviour.
  const acquireDeadlineRef  = useRef(null)
  const heldFixTimerRef     = useRef(null)  // releases a withheld first fix at the deadline
  // True once a position has actually been shown to the user this
  // session — latches like goodFixReceivedRef, so the grace window can
  // only ever withhold the FIRST displayed fix, never a later one.
  const shownPositionRef    = useRef(false)

  // ---------------------------------------------------------------------
  // Feature 1 — automatic route recalculation when off-route.
  // ---------------------------------------------------------------------
  // Deliberately takes the live GPS point + the freshly-computed remaining
  // distance as plain arguments (rather than reading state) so this stays
  // a stable, dependency-free callback — it never needs to be recreated,
  // which in turn keeps processPosition's identity stable too.
  const maybeRecalculate = useCallback((lat, lng, currentRemainingM, accuracyM, speedMS = null, courseDeg = null) => {
    // TEMPORARY (see utils/rerouteDebug.js) — GPS snapshot at the moment
    // this reroute was considered. This pipeline never smooths/snaps the
    // coordinate value itself (see processPosition's "Store TRUE GPS
    // coordinate — never snapped, never adjusted" comment); the only
    // filtering that happens is hard/soft-reject deciding whether a
    // reading is used AT ALL (and maybeRecalculate is only ever called
    // with one that was) — so "filtered" here means exactly that: this
    // exact coordinate, confirmed to have already passed that gate.
    const debugBase = {
      rawLat: lat, rawLng: lng,
      filteredLat: lat, filteredLng: lng,
      passedGpsFilter: true,
      gpsAccuracyM: accuracyM, gpsSpeedMS: speedMS, gpsHeadingDeg: courseDeg,
      currentRemainingM,
    }
    if (!destRef.current?.id) { logRerouteEvent({ ...debugBase, skipped: 'no-destination' }); return null }
    if (currentRemainingM != null && currentRemainingM < RECALC_MIN_REMAINING_M) {
      logRerouteEvent({ ...debugBase, skipped: 'below-min-remaining', minRemainingM: RECALC_MIN_REMAINING_M })
      return
    }
    const now = Date.now()
    if (now - lastRecalcAtRef.current < RECALC_COOLDOWN_MS) {
      logRerouteEvent({ ...debugBase, skipped: 'cooldown', cooldownMsRemaining: RECALC_COOLDOWN_MS - (now - lastRecalcAtRef.current) })
      return // avoid recalculation loops
    }

    // Only carry the sticky preference forward if the current fix isn't a
    // decisively better fix than whichever one originally set it — see
    // STICKY_ACCURACY_IMPROVEMENT_TO_RESET_M above. If lastSnappedAccuracyRef
    // is null (shouldn't happen alongside a non-null lastSnappedNodeRef in
    // practice, but fail safe) the preference is trusted as before.
    const stickyAccuracyM = lastSnappedAccuracyRef.current
    const stickyIsStale = (
      lastSnappedNodeRef.current != null &&
      stickyAccuracyM != null && accuracyM != null &&
      (stickyAccuracyM - accuracyM) >= STICKY_ACCURACY_IMPROVEMENT_TO_RESET_M
    )
    const preferNodeId = stickyIsStale ? null : lastSnappedNodeRef.current

    // Installs a freshly computed route as the live route. Shared by the
    // local GPS reroute below.
    const applyReroute = (r) => {
      routeRef.current  = r.path
      lastSnappedNodeRef.current = r.snapped_to ?? null
      lastSnappedAccuracyRef.current = r.snapped_to ? accuracyM : null
      announced.current = new Set() // fresh route -> distance thresholds can fire again
      pendingArrivalRef.current = false
      lastMatchIndexRef.current = null // new path — old segment index is meaningless, re-search whole path next tick
      offStreakRef.current = 0
      onStreakRef.current  = 0
      setRemainingPath(r.path)
      setRemainingDist(Math.round(r.distance_m))
      setLiveEta(r.eta_minutes)
      setFullPath(r.path)
      setFullDistance(r.distance_m)
      setFullEta(r.eta_minutes)
      setRecalcVersion((v) => v + 1)
      offRouteRef.current = false
      setOffRoute(false)
      showGuidance('Route recalculated', 2500)
    }

    // On-device routing (default): the route is computed and applied right
    // here, in this same tick. Nothing is ever in flight, so there is no
    // in-flight flag to hold, no request generation to capture and no
    // stale response to discard. Returns the new route's distance
    // so processPosition can finish THIS tick against the new route rather
    // than the one that was just replaced.
    {
      lastRecalcAtRef.current = now
      try {
        const r = getRouteFromCoordsSync(lat, lng, destRef.current.id, accuracyM, preferNodeId, { isReroute: true })
        logRerouteEvent({
          ...debugBase,
          preferNodeSent: preferNodeId,
          responseSource: r.source ?? null,
          responseDistanceM: r.distance_m,
          responseSnappedTo: r.snapped_to ?? null,
          responsePathLength: Array.isArray(r.path) ? r.path.length : null,
          responseWarning: r.warning ?? null,
        })
        if (r.blocked) { showGuidance(r.warning, 10000); return null }
        applyReroute(r)
        return r.distance_m
      } catch (e) {
        logRerouteEvent({ ...debugBase, preferNodeSent: preferNodeId, error: String(e?.message ?? e) })
        // No route right now — leave the off-route state as is; the next
        // GPS tick retries once the cooldown passes.
        return null
      }
    }

  }, [showGuidance])

  // ---------------------------------------------------------------------
  // Shared processing pipeline — both real and simulated positions land
  // here. This is identical to the old useUserLocation's onPosition().
  // ---------------------------------------------------------------------
  const processPosition = useCallback((lat, lng, acc, speedMS = null, courseDeg = null) => {
    const accuracyM = acc ?? null
    const now = Date.now()

    // ── HARD REJECT ────────────────────────────────────────────────────────
    // Throw away any reading that is wildly inaccurate (e.g. ±50 000m).
    // These come from cell-tower or cached network positioning and tell us
    // nothing useful. We never update state from them.
    if (accuracyM !== null && accuracyM > GPS_HARD_REJECT_M) {
      // Still update the accuracy display so the user sees "Low GPS signal",
      // but only before the first good fix: afterwards the dot stays put.
      if (!goodFixReceivedRef.current) {
        setAccuracy(accuracyM)
        setAcquiringGps(true)
      }
      return  // ← discard the coordinates entirely
    }

    // ── SOFT REJECT ────────────────────────────────────────────────────────
    // If we already have a good position and this reading is significantly
    // worse, keep the existing position.  Prevents a 12m fix being
    // overwritten by a 500m regression from a momentary network blip.
    const currentBest = bestAccuracyRef.current
    if (
      accuracyM !== null &&
      accuracyM > GPS_SOFT_REPLACE_M &&       // new reading is coarse
      currentBest !== null &&
      currentBest < GPS_SOFT_REPLACE_M &&     // existing fix is good
      accuracyM > currentBest * 2             // and noticeably worse
    ) {
      // Update displayed accuracy so the pill shows the regression,
      // but DO NOT move the dot. Do not flip back to "acquiring" once a
      // good fix exists.
      setAccuracy(accuracyM)
      if (!goodFixReceivedRef.current) setAcquiringGps(true)
      return  // ← keep existing position
    }

    // Confirm a low-confidence endpoint before moving the marker or progress.
    // Both the voice prompt and Home consume this same accepted fix.
    const coarseArrival = accuracyM > OFF_ROUTE_MAX_M && destRef.current &&
      isAtDestination(lat, lng, destRef.current, 0, accuracyM)
    if (coarseArrival && !pendingArrivalRef.current) {
      pendingArrivalRef.current = true
      return
    }
    pendingArrivalRef.current = false

    // ── ACCEPT ─────────────────────────────────────────────────────────────
    // A valid fix reaching here proves the watch has recovered from any
    // prior transient error (see the watchPosition error handler above),
    // so clear a stale "GPS: timeout" message rather than leaving it
    // displayed after GPS has actually come back.
    setError(null)
    if (accuracyM !== null) {
      if (bestAccuracyRef.current === null || accuracyM < bestAccuracyRef.current) {
        bestAccuracyRef.current = accuracyM
      }
    }
    lastPositionAtRef.current = now

    const isRough = accuracyM !== null && accuracyM > GPS_ACCURACY_THRESHOLD_M
    if (!isRough) goodFixReceivedRef.current = true
    // Waiting for a good fix is temporary: some phones never do better than
    // 50 m, and they must still navigate once the waiting window closes.
    const waitOver = now >= (acquireDeadlineRef.current ?? 0)
    const isAcquiring = isRough && !goodFixReceivedRef.current &&
                        !(waitOver && accuracyM <= GPS_SOFT_REPLACE_M)

    // Keep the accuracy readout / "Obtaining your location…" status text
    // live for the whole acquiring window, regardless of whether we're
    // about to withhold the position itself below.
    setAccuracy(accuracyM)
    setAcquiringGps(isAcquiring)

    // Priority 2 (Phase 4.7) root cause — see GPS_ACQUIRE_GRACE_MS above.
    // Only the FIRST fix of a session can ever be withheld here
    // (shownPositionRef latches true the instant anything is displayed),
    // and only while still isAcquiring AND the grace window hasn't
    // expired yet — so this never delays a genuinely accurate fix, and
    // never blocks longer than GPS_ACQUIRE_GRACE_MS even on poor signal.
    clearTimeout(heldFixTimerRef.current)
    if (isAcquiring && !shownPositionRef.current) {
      const deadline = acquireDeadlineRef.current
      if (deadline != null && now < deadline) {
        // A phone lying still may never report again, so show this fix when
        // the window closes unless a newer one replaces it first.
        heldFixTimerRef.current = setTimeout(() => {
          shownPositionRef.current = true
          setPosition({ lat, lng })
        }, deadline - now)
        return // still narrowing in — nothing to show yet
      }
    }
    shownPositionRef.current = true

    // Store TRUE GPS coordinate — never snapped, never adjusted.
    setPosition({ lat, lng })

    // Priority 2 — only trust course-over-ground while actually walking;
    // a valid-looking `heading` at near-zero speed is usually stale/noise
    // from the last time the device was moving, not a real bearing.
    setSpeed(speedMS)
    setGpsCourse(
      speedMS != null && speedMS > GPS_COURSE_MIN_SPEED_MS &&
      courseDeg != null && !Number.isNaN(courseDeg)
        ? courseDeg
        : null
    )

    if (!routeRef.current?.length) return

    // Suppress route logic while GPS is still acquiring to avoid false
    // off-route detection and reroutes from a bad initial cell/WiFi fix.
    if (isAcquiring) return

    // Internal routing calculations can use the matched position if needed,
    // but the public `position` state must remain the raw GPS coordinate.
    //
    // matchToPath is windowed around the previous tick's matched segment
    // (lastMatchIndexRef) rather than searching the whole path fresh every
    // time — see utils/geo.js for why that's what stops the match jumping
    // to an unrelated, lookalike stretch of the route on GPS noise. The
    // window is reset to null (whole-path search) by setRoute/clearRoute
    // and after every successful reroute, since a new path's segment
    // indices have nothing to do with the old one's.
    const match = matchToPath(lat, lng, routeRef.current, lastMatchIndexRef.current)
    if (!match) return
    // Too far from every walkway to join the route: leave it alone, so this
    // point never replaces it or counts as progress or arrival along it.
    if (match.distance > MAX_GPS_JOIN_M && destRef.current?.id &&
        isAwayFromCampus(lat, lng, destRef.current.id)) {
      showGuidance('You are away from campus. Live directions start when you get closer.', 4000)
      return
    }
    lastMatchIndexRef.current = match.segmentIndex
    const distFromPath = match.distance

    // Accuracy-scaled hysteresis with a consecutive-sample confirmation —
    // see the OFF_ROUTE_* constants above for the reasoning. wasOffRoute is
    // a snapshot of the CONFIRMED state at the start of this tick; the
    // streak counters below only ever move the confirmed state on the
    // Nth consecutive sample, never on a single reading.
    const wasOffRoute    = offRouteRef.current
    const enterThreshold = offRouteEnterThresholdM(accuracyM)
    const clearThreshold = enterThreshold * OFF_ROUTE_CLEAR_RATIO

    // A fix coarser than the off-route ceiling cannot tell a detour from
    // noise, so it moves neither streak (halls and crowds give 80-150 m).
    const coarseFix = typeof accuracyM === 'number' && accuracyM > OFF_ROUTE_MAX_M
    let isOffRoute = wasOffRoute
    if (coarseFix) {
      // keep the confirmed state and both streaks as they were
    } else if (!wasOffRoute) {
      offStreakRef.current = distFromPath > enterThreshold ? offStreakRef.current + 1 : 0
      onStreakRef.current = 0
      if (offStreakRef.current >= OFF_ROUTE_CONFIRM_SAMPLES) {
        isOffRoute = true
        offStreakRef.current = 0
      }
    } else {
      onStreakRef.current = distFromPath <= clearThreshold ? onStreakRef.current + 1 : 0
      offStreakRef.current = 0
      if (onStreakRef.current >= OFF_ROUTE_CONFIRM_SAMPLES) {
        isOffRoute = false
        onStreakRef.current = 0
      }
    }
    offRouteRef.current = isOffRoute

    if (isOffRoute) {
      setOffRoute(true)
      // Only (re)announce on the tick the state actually changed, so the
      // banner text doesn't get re-set (and voice guidance re-triggered
      // downstream) on every tick for the whole time the user stays
      // off-route — just once, when they first leave the route.
      if (!wasOffRoute) showGuidance('Off route detected — recalculating route…', 10000)
    } else {
      setOffRoute(false)
      // Back on route: drop the off-route message instead of leaving it up.
      if (wasOffRoute) showGuidance(null)
    }

    const remaining = remainingPathFromMatch(routeRef.current, match)
    setRemainingPath(remaining)

    let remDist = pathLength(remaining)
    setRemainingDist(Math.round(remDist))
    setLiveEta(Math.round((remDist / 1.4 / 60) * 10) / 10)

    if (isOffRoute) {
      // With on-device routing the reroute completes inside this call, so
      // the arrival / distance-callout checks below must run against the
      // NEW route's remaining distance, not the one it just replaced.
      const reroutedDistM = maybeRecalculate(lat, lng, remDist, accuracyM, speedMS, courseDeg)
      if (reroutedDistM != null) remDist = reroutedDistM
    }

    // A GPS point can project onto the end of the route from well away.
    // Check the actual fix before announcing arrival.
    if (isAtDestination(lat, lng, destRef.current, remDist, accuracyM) && !announced.current.has('arrived')) {
      announced.current.add('arrived')
      // Don't let a stale "Xm from destination" callout fire after arrival
      // has already been announced (e.g. on a later, jitter-widened tick).
      DISTANCE_CALLOUT_THRESHOLDS_M.forEach((t) => announced.current.add(t))
      showGuidance('You have arrived!', 4000)
    } else {
      for (const threshold of DISTANCE_CALLOUT_THRESHOLDS_M) {
        if (remDist <= threshold) {
          if (!announced.current.has(threshold)) {
            announced.current.add(threshold)
            showGuidance(`${threshold}m from destination`, 4000)
          }
          break
        }
      }
    }
  }, [maybeRecalculate, showGuidance])

  /** Set the simulated position AND run it through the shared pipeline,
   *  in one synchronous call — not via a watching effect, so there's no
   *  extra render cycle and no risk of effect-ordering surprises. */
  const applySimulatedPosition = useCallback((pos) => {
    simPositionRef.current = pos
    setSimPosition(pos)
    processPosition(pos.lat, pos.lng, SIMULATED_ACCURACY_M)
  }, [processPosition])

  // ---------------------------------------------------------------------
  // Real GPS
  // ---------------------------------------------------------------------
  const startRealWatch = useCallback(() => {
    // Idempotency guard — every call site assumes start()/startTracking()
    // is a no-op if a watch is already running, but nothing previously
    // enforced that here. navigator.geolocation.watchPosition() does not
    // dedupe: calling it again while a watch is already active creates a
    // second, fully independent subscription and leaks the first one's ID
    // (watchId.current only ever holds the latest, so stopRealWatch() can
    // only ever clear one of them). Most call sites guard with
    // `if (!tracking)`, but that's racy against React's async state
    // updates, and the "Retry" button in the location-permission banner
    // has no guard at all — reachable via an ordinary fast double-tap.
    if (watchId.current !== null) return
    if (!navigator.geolocation) {
      setError('Geolocation not supported on this device.')
      return
    }
    setError(null)
    setPermissionDenied(false)
    setTracking(true)
    goodFixReceivedRef.current = false  // reset so acquiring state fires for new session
    bestAccuracyRef.current   = null      // reset best-accuracy tracking
    lastPositionAtRef.current = null
    shownPositionRef.current  = false                    // Priority 2 (Phase 4.7)
    acquireDeadlineRef.current = Date.now() + GPS_ACQUIRE_GRACE_MS  // Priority 2 (Phase 4.7)
    watchId.current = navigator.geolocation.watchPosition(
      (pos) => processPosition(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, pos.coords.speed, pos.coords.heading),
      (err) => {
        setError(`GPS: ${err.message}`)
        // Bug found during production verification (Section 4 — GPS loss /
        // recovery), reproducible from the code: watchPosition's error
        // callback can fire for a transient condition (code 2
        // POSITION_UNAVAILABLE, code 3 TIMEOUT — both common indoors or
        // near buildings) without the underlying watch actually stopping;
        // per the Geolocation API, the browser keeps calling this same
        // watch and can resume firing the success callback once a fix is
        // available again. But processPosition (the success callback)
        // never sets `tracking` back to true or clears `error` — nothing
        // does, anywhere, except the various start()-style functions. So
        // flipping `tracking` off here for a transient error left the UI
        // (voice guidance, heading-up, live route updates, the "Tracking"
        // indicator — all gated on `tracking`) permanently believing GPS
        // had failed even after it silently recovered, until the user
        // noticed and manually re-toggled tracking.
        //
        // code 1 === GeolocationPositionError.PERMISSION_DENIED is
        // different — the browser will never call this watch again
        // without the user re-granting permission, so tracking really has
        // stopped and turning it off here is correct.
        if (err.code === 1) {
          clearTimeout(heldFixTimerRef.current)
          navigator.geolocation.clearWatch(watchId.current)
          watchId.current = null
          setTracking(false)
          setPermissionDenied(true)
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
    )
  }, [processPosition])

  const stopRealWatch = useCallback(() => {
    clearTimeout(heldFixTimerRef.current)
    if (watchId.current !== null) {
      navigator.geolocation.clearWatch(watchId.current)
      watchId.current = null
    }
  }, [])

  // After a screen lock the watch can stay silent and the first fix on
  // return may be far from the last match. Forget the old route position and
  // streaks, and restart the watch if nothing arrived for 15 s.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || watchId.current === null) return
      lastMatchIndexRef.current = null
      offStreakRef.current = 0
      onStreakRef.current = 0
      const last = lastPositionAtRef.current
      if (last !== null && Date.now() - last < 15000) return
      // A resumed watch is not a fresh fix. Drop stale routing and heading inputs.
      clearTimeout(heldFixTimerRef.current)
      setPosition(null)
      setAccuracy(null)
      setSpeed(null)
      setGpsCourse(null)
      pendingArrivalRef.current = false
      navigator.geolocation.clearWatch(watchId.current)
      watchId.current = navigator.geolocation.watchPosition(
        (pos) => processPosition(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, pos.coords.speed, pos.coords.heading),
        (err) => setError(`GPS: ${err.message}`),
        { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
      )
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [processPosition])

  // After a denial, picking "allow" in the browser's site settings should bring
  // the location back without tapping Retry.
  useEffect(() => {
    if (!permissionDenied || !navigator.permissions?.query) return undefined
    let live = true
    let status
    const onChange = () => { if (live && status.state === 'granted') startRealWatch() }
    navigator.permissions.query({ name: 'geolocation' }).then(result => {
      if (!live) return
      status = result
      status.addEventListener('change', onChange)
    }).catch(() => {})
    return () => { live = false; status?.removeEventListener('change', onChange) }
  }, [permissionDenied, startRealWatch])

  // ---------------------------------------------------------------------
  // Public start/stop — picks real vs simulated source automatically
  // ---------------------------------------------------------------------
  const start = useCallback(() => {
    if (useSimulatedGPS) {
      setError(null)
      setTracking(true)
      if (!simPositionRef.current) applySimulatedPosition(DEFAULT_SIM_POSITION)
    } else {
      startRealWatch()
    }
  }, [useSimulatedGPS, startRealWatch, applySimulatedPosition])

  const stopAutoWalkInternal = useCallback(() => {
    if (autoWalkTimer.current !== null) {
      clearInterval(autoWalkTimer.current)
      autoWalkTimer.current = null
    }
    setAutoWalking(false)
  }, [])

  const stop = useCallback(() => {
    window.dispatchEvent(new CustomEvent('campus:navigation-state', { detail: { active: false } }))
    stopRealWatch()
    stopAutoWalkInternal()
    setTracking(false)
    setPosition(null)
    setAccuracy(null)
    setAcquiringGps(false)
    goodFixReceivedRef.current = false
    bestAccuracyRef.current    = null
    lastPositionAtRef.current  = null
    shownPositionRef.current   = false                    // Priority 2 (Phase 4.7)
    acquireDeadlineRef.current = null                      // Priority 2 (Phase 4.7)
    routeRef.current = null
    destRef.current = null
    announced.current = new Set()
    setRemainingPath(null)
    setRemainingDist(null)
    setLiveEta(null)
    showGuidance(null)
    offRouteRef.current = false
    setOffRoute(false)
    setHasRoute(false)
    setFullPath(null)
    setFullDistance(null)
    setFullEta(null)
    setRecalculating(false)
  }, [stopRealWatch, stopAutoWalkInternal, showGuidance])

  const setRoute = useCallback((path, destLat, destLng, destId, eventInfo = null, fromGate = false) => {
    // Protect the route synchronously, before React effects/GPS permission.
    window.dispatchEvent(new CustomEvent('campus:navigation-state', { detail: { active: true } }))
    stopAutoWalkInternal()
    setClosureStop(null)
    pendingArrivalRef.current = false
    routeRef.current  = path
    destRef.current   = { lat: destLat, lng: destLng, id: destId ?? null, eventInfo, fromGate }
    lastSnappedNodeRef.current = null
    lastSnappedAccuracyRef.current = null
    lastMatchIndexRef.current = null
    offStreakRef.current = 0
    onStreakRef.current = 0
    setActiveDestination(destRef.current)
    announced.current = new Set()
    walkedMetersRef.current = 0
    const dist = pathLength(path)
    setRemainingPath(path)
    setRemainingDist(dist)
    setFullPath(path)
    setFullDistance(dist)
    setFullEta(Math.round((dist / 1.4 / 60) * 10) / 10)
    offRouteRef.current = false
    setOffRoute(false)
    setHasRoute(true)
    showGuidance('Navigation started. Follow the blue route.', 3000)
  }, [stopAutoWalkInternal, showGuidance])

  const clearRoute = useCallback(() => {
    window.dispatchEvent(new CustomEvent('campus:navigation-state', { detail: { active: false } }))
    stopAutoWalkInternal()
    routeRef.current = null
    destRef.current  = null
    lastSnappedAccuracyRef.current = null
    lastMatchIndexRef.current = null
    offStreakRef.current = 0
    onStreakRef.current = 0
    setActiveDestination(null)
    announced.current = new Set()
    walkedMetersRef.current = 0
    setRemainingPath(null)
    setRemainingDist(null)
    setLiveEta(null)
    showGuidance(null)
    offRouteRef.current = false
    setOffRoute(false)
    setHasRoute(false)
    setFullPath(null)
    setFullDistance(null)
    setFullEta(null)
    setRecalculating(false)
  }, [stopAutoWalkInternal, showGuidance])

  // ---------------------------------------------------------------------
  // Listen above the page router so a schedule visit cannot strand an active trip.
  const recheckTrip = useEffectEvent(() => {
    const dest = destRef.current
    if (!dest?.id || announced.current.has('arrived')) return
    let route
    try {
      const live = tracking && position && !acquiringGps
        ? getVisitorRouteSync(position.lat, position.lng, dest.id, accuracy) : null
      route = live ?? getRouteSync('main-gate', dest.id)
      if (!route.blocked) {
        setRoute(route.path, dest.lat, dest.lng, dest.id, dest.eventInfo, !live)
        setRecalcVersion(n => n + 1)
        return
      }
    } catch { /* Stop if the updated trip cannot be checked. */ }
    clearRoute()
    setClosureStop(route?.warning || 'Road status changed. Please check directions again.')
  })
  useEffect(() => {
    const signature = roads => JSON.stringify(roads.filter(s => s.closed).map(s => [s.id, s.bbox]))
    let last = signature(getRoadSegmentsSnapshot())
    return subscribe('closures', roads => {
      const next = signature(roads)
      if (next !== last) {
        last = next
        recheckTrip()
      }
    })
  }, [])

  // Dev-mode simulation controls
  // ---------------------------------------------------------------------

  /** Turn simulation on/off. Turning on immediately starts tracking with
   *  simulated coordinates; turning off hands control back to real GPS
   *  (if tracking was active) — same as the "Reset to actual GPS" button. */
  const toggleSimulatedGPS = useCallback(() => {
    if (!devModeAvailable) return
    const next = !useSimulatedGPS
    setUseSimulatedGPS(next)
    if (next) {
      stopRealWatch()
      setError(null)
      setTracking(true)
      if (!simPositionRef.current) applySimulatedPosition(DEFAULT_SIM_POSITION)
    } else if (tracking) {
      startRealWatch()
    }
  }, [devModeAvailable, useSimulatedGPS, tracking, stopRealWatch, startRealWatch, applySimulatedPosition])

  const resetToActualGPS = useCallback(() => {
    if (!devModeAvailable) return
    stopAutoWalkInternal()
    setUseSimulatedGPS(false)
    simPositionRef.current = null
    setSimPosition(null)
    if (tracking) startRealWatch()
  }, [devModeAvailable, tracking, startRealWatch, stopAutoWalkInternal])

  const ensureSimulationActive = useCallback(() => {
    if (!devModeAvailable) return
    if (!useSimulatedGPS) {
      stopRealWatch()
      setUseSimulatedGPS(true)
    }
    setError(null)
    setTracking(true)
  }, [devModeAvailable, useSimulatedGPS, stopRealWatch])

  /** Nudge the simulated position by a lat/lng delta (used by the N/S/E/W buttons). */
  const moveSim = useCallback((dLat, dLng) => {
    if (!devModeAvailable) return
    ensureSimulationActive()
    const base = simPositionRef.current ?? DEFAULT_SIM_POSITION
    applySimulatedPosition({ lat: base.lat + dLat, lng: base.lng + dLng })
  }, [devModeAvailable, ensureSimulationActive, applySimulatedPosition])

  /** Set the simulated position directly (used by the lat/lng inputs). */
  const setSimLatLng = useCallback((lat, lng) => {
    if (!devModeAvailable) return
    if (Number.isNaN(lat) || Number.isNaN(lng)) return
    ensureSimulationActive()
    applySimulatedPosition({ lat, lng })
  }, [devModeAvailable, ensureSimulationActive, applySimulatedPosition])

  /** Jump 80m away from the current position, to test the off-route warning. */
  const goOffRoute = useCallback(() => {
    if (!devModeAvailable) return
    ensureSimulationActive()
    const base = simPositionRef.current ?? position ?? DEFAULT_SIM_POSITION
    const offset = destinationPoint(base.lat, base.lng, 90, OFF_ROUTE_TEST_DISTANCE_M)
    applySimulatedPosition(offset)
  }, [devModeAvailable, ensureSimulationActive, position, applySimulatedPosition])

  /** Walk automatically along the current route, one tick per second,
   *  resuming from wherever the dot currently is. */
  const startAutoWalk = useCallback(() => {
    if (!devModeAvailable || !routeRef.current?.length) return
    ensureSimulationActive()

    const total = pathLength(routeRef.current)
    const alreadyWalked = remainingDist != null ? Math.max(0, total - remainingDist) : 0
    walkedMetersRef.current = alreadyWalked

    if (autoWalkTimer.current !== null) clearInterval(autoWalkTimer.current)
    setAutoWalking(true)
    autoWalkTimer.current = setInterval(() => {
      walkedMetersRef.current += AUTO_WALK_STEP_M
      const path = routeRef.current
      if (!path?.length) { stopAutoWalkInternal(); return }
      const next = pointAtDistanceAlongPath(path, walkedMetersRef.current)
      applySimulatedPosition(next)
      if (walkedMetersRef.current >= pathLength(path)) {
        stopAutoWalkInternal()
      }
    }, AUTO_WALK_INTERVAL_MS)
  }, [devModeAvailable, ensureSimulationActive, remainingDist, stopAutoWalkInternal, applySimulatedPosition])

  const stopAutoWalk = useCallback(() => {
    stopAutoWalkInternal()
  }, [stopAutoWalkInternal])

  // Clean up any running interval/watch on unmount.
  useEffect(() => {
    return () => {
      window.dispatchEvent(new CustomEvent('campus:navigation-state', { detail: { active: false } }))
      stopRealWatch()
      clearTimeout(guidanceTimer.current)
      if (autoWalkTimer.current !== null) clearInterval(autoWalkTimer.current)
    }
  }, [stopRealWatch])

  // Previously a fresh object literal on every render, which meant every
  // consumer of useLocationContext() (Home.jsx, MapView.jsx, etc.) re-
  // rendered on every single GPS tick, whether or not the specific fields
  // it actually reads changed. Memoized against every value it closes
  // over, so a new object is only produced when something in it actually
  // changed. The callbacks (start, stop, setRoute, ...) are already stable
  // (useCallback), so in practice this recomputes on state changes only —
  // once per accepted GPS fix, not once per render for unrelated reasons.
  const value = useMemo(() => ({
    // existing public API — unchanged
    position, accuracy, acquiringGps, tracking, error,
    // Priority 11 (Phase 4.2.7) — lets the UI show a specific "location
    // access needed" prompt with a retry action, instead of staying silent.
    permissionDenied,
    remainingPath, remainingDist, liveEta,
    guidance, offRoute,
    start, stop, setRoute, clearRoute,
    // Priority 2 (Phase 4.2.4) — GPS course-over-ground + speed for the
    // heading-fusion hook (useNavCamera)
    speed, gpsCourse,

    // Feature 1 — automatic recalculation
    fullPath, fullDistance, fullEta,
    recalculating, recalcVersion,
    destination: activeDestination, closureStop,

    // dev-mode additions
    devModeAvailable,
    useSimulatedGPS,
    simPosition,
    hasRoute,
    autoWalking,
    toggleSimulatedGPS,
    moveSim,
    setSimLatLng,
    startAutoWalk,
    stopAutoWalk,
    goOffRoute,
    resetToActualGPS,
  }), [
    position, accuracy, acquiringGps, tracking, error,
    permissionDenied, remainingPath, remainingDist, liveEta, guidance, offRoute,
    start, stop, setRoute, clearRoute, speed, gpsCourse,
    fullPath, fullDistance, fullEta, recalculating, recalcVersion, activeDestination, closureStop,
    devModeAvailable, useSimulatedGPS, simPosition, hasRoute, autoWalking,
    toggleSimulatedGPS, moveSim, setSimLatLng, startAutoWalk, stopAutoWalk,
    goOffRoute, resetToActualGPS,
  ])

  return <LocationContext.Provider value={value}>{children}</LocationContext.Provider>
}
