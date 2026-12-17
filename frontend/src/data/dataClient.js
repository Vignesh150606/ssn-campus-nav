/**
 * The public data client loads the build's campus locations and graph plus
 * the published schedule, menus, closures and posters. It keeps the last
 * usable values in IndexedDB and revalidates subscribed datasets in the
 * background. The Cloudflare build polls a static version pointer.
 *
 * Split-host dev and test builds can set VITE_SNAPSHOT_BASE_URL and
 * optionally VITE_SNAPSHOT_BUCKET_SECONDS. Admin writes use the live API.
 */
import { API_BASE } from '../apiBase'
import { cacheBundleResource, getCachedBundleResource, setNavigationStatus,
  reportBackendReachability, reportPublicReachability, reportSynchronizationFailure } from '../offline/offlineBundle'
import { loadGraph } from '../routing/graphData'
import { graphHash as hashJSON } from '../routing/validateGraph'
import { idbUpdate, STORE_BUNDLE_CACHE } from '../offline/db'
import { campusDay } from '../utils/campusDate.js'

const SNAP_BASE = (import.meta.env.VITE_SNAPSHOT_BASE_URL || '').replace(/\/+$/, '')
const COMBINED = import.meta.env.VITE_CLOUDFLARE === true
const LOCATIONS_VERSION = import.meta.env.CAMPUS_LOCATIONS_VERSION
const BUCKET_S = Number(import.meta.env.VITE_SNAPSHOT_BUCKET_SECONDS) || 0
const MIN = 60_000
// Cloudflare static asset requests are free and unlimited. Snapshot refresh
// uses static files. Event QR, media and admin actions still use the Worker.
const SNAPSHOT_REFRESH = {
  openFreshMs: 2 * MIN,
  intervalMs: 2 * MIN,
  retryBaseMs: 5 * MIN,
  jitter: 0.2,
  maximumBackoffMs: 30 * MIN,
  maximumFailures: 3,
  timeoutMs: 8_000,
  claimMs: 15_000,
  manualIntervalMs: 30_000,
  storageKey: 'ssn_campus_static_snapshot_refresh_v1',
}
const staticSnapshotKey = 'static-campus-snapshot'
const DATASETS = {
  // baked: same-origin raw JSON, no envelope
  locations: { baked: true, file: '/data/locations.json', live: '/api/locations', idbKey: 'locations', ttl: 10 * MIN },
  // live snapshots: envelope {schema, version, updated_at, meta, data}
  schedule:  { file: '/schedule.json', live: '/api/events',        idbKey: 'events',          ttl: 30_000 },
  closures:  { file: '/closures.json', live: '/api/road-segments', idbKey: 'road-segments',   ttl: 30_000 },
  menus:     { file: '/menus.json',    live: null,                 idbKey: 'snapshot-menus',  ttl: 60_000 },
  posters:   { file: '/posters.json',  live: 'derive-from-events',  idbKey: 'snapshot-posters', ttl: 2 * MIN },
}

const mem = {}          // name -> { data, version, fetchedAt, meta, source }
const inflight = {}     // name -> Promise
const listeners = {}    // name -> Set<fn>
const refreshTimers = {} // Only actively displayed datasets are polled.
const bundleNames = ['schedule', 'closures', 'menus', 'posters']
let bundleInFlight
let bundleTimer
const initialBundleState = { nextAllowedAt: 0, failures: 0, stopped: false }
let bundleState = initialBundleState
let lastBundleError
let bundleOpened = false
let bundleOpening = true
let sharedStorageAvailable = true
let staticSnapshot

const clone = (x) => (typeof structuredClone === 'function' ? structuredClone(x) : JSON.parse(JSON.stringify(x)))

function httpError(message, status) {
  const e = new Error(message)
  e.status = status
  return e
}

async function timedFetch(url, options = {}, timeoutMs = 8000, read = res => res) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    return await read(await fetch(url, { ...options, signal: ctl.signal }))
  } catch (e) {
    if (e.name === 'AbortError') {
      const t = new Error('Request timed out — check your connection and try again.')
      t.status = 0
      t.timeout = true
      throw t
    }
    throw e
  } finally {
    clearTimeout(timer)
  }
}

function timedJSON(url, options = {}, timeoutMs = 8000) {
  // Keep the abort deadline active while receiving/parsing the body too.
  return timedFetch(url, options, timeoutMs, async res => {
    let json
    try { json = await res.json() }
    catch (error) {
      if (res.ok || error.name === 'AbortError') throw error
      json = {}
    }
    return { res, json }
  })
}

async function liveJSON(path, timeoutMs = 8000) {
  const { res, json } = await timedJSON(`${API_BASE}${path}`, {}, timeoutMs)
  if (!res.ok) {
    throw httpError(json?.detail || `Request failed: ${res.status}`, res.status)
  }
  reportBackendReachability(true)
  return json
}

// ── validation: never let a malformed file replace good data ──────────────
function validShape(name, data) {
  if (name === 'locations') return Array.isArray(data) && data.length > 0 && new Set(data.map(l => l?.id)).size === data.length && data.every(l => l && typeof l.id === 'string' && l.id && Number.isFinite(l.lat) && Math.abs(l.lat) <= 90 && Number.isFinite(l.lng) && Math.abs(l.lng) <= 180)
  if (name === 'closures') return Array.isArray(data) && data.length > 0 && new Set(data.map(s => s?.id)).size === data.length && data.every(s => s && typeof s.id === 'string' && typeof s.closed === 'boolean' && s.bbox && ['lat_min', 'lat_max', 'lng_min', 'lng_max'].every(k => Number.isFinite(s.bbox[k])) && s.bbox.lat_min <= s.bbox.lat_max && s.bbox.lng_min <= s.bbox.lng_max)
  if (name === 'menus') return data && typeof data === 'object' && !Array.isArray(data)
  return Array.isArray(data)
}

// ── network sources ───────────────────────────────────────────────────────
async function fetchSnapshot(name, timeoutMs) {
  const def = DATASETS[name]
  if (!def.baked && !SNAP_BASE) throw new Error('VITE_SNAPSHOT_BASE_URL not set')
  let url = def.baked ? def.file : `${SNAP_BASE}${def.file}`
  if (!def.baked && BUCKET_S > 0) url += `?b=${Math.floor(Date.now() / (BUCKET_S * 1000))}`
  const { res, json } = await timedJSON(url, def.baked ? {} : { cache: 'no-cache' }, timeoutMs)
  if (!res.ok) throw httpError(`snapshot ${name}: HTTP ${res.status}`, res.status)
  if (def.baked) {
    if (!validShape(name, json)) throw new Error(`snapshot ${name}: bad data shape`)
    const bakedVersion = LOCATIONS_VERSION ? await hashJSON(json) : undefined
    if (LOCATIONS_VERSION && bakedVersion !== LOCATIONS_VERSION) throw new Error('Campus locations do not match this app deployment.')
    return { data: json, version: 0, meta: { bakedVersion }, source: 'snapshot' }
  }
  const result = snapshotEnvelope(name, json, res)
  if (result.revalidated) reportPublicReachability()
  return result
}

function snapshotEnvelope(name, json, res) {
  if (!json || json.schema !== 1 || !('data' in json)) throw new Error(`snapshot ${name}: bad envelope`)
  if (!validShape(name, json.data)) throw new Error(`snapshot ${name}: bad data shape`)
  return { data: json.data, version: Number(json.version) || 0, meta: json.meta || {}, source: 'snapshot',
    revalidated: res.headers.get('X-SSN-Snapshot-Source') !== 'sw-cache' }
}

function validPointer(pointer) {
  return pointer && Number.isSafeInteger(pointer.sequence) && pointer.sequence > 0 &&
    pointer.schemaVersion === 1 && typeof pointer.hash === 'string' && /^[a-f0-9]{64}$/.test(pointer.hash) &&
    pointer.file === 'snapshot.' + pointer.hash + '.json' &&
    typeof pointer.generatedAt === 'string' && Number.isFinite(Date.parse(pointer.generatedAt))
}

function validStaticData(pointer, data) {
  return data && bundleNames.every(name => {
    const view = data[name]
    if (name === 'schedule' && (!Array.isArray(view?.data) ||
        !view.data.every(event => typeof event?.id === 'string' && typeof event.name === 'string'))) return false
    return view?.schema === 1 && view.updated_at === pointer.generatedAt &&
      view.version === Date.parse(pointer.generatedAt) && view.meta && typeof view.meta === 'object' &&
      !Array.isArray(view.meta) && validShape(name, view.data)
  })
}

function checkSequence(pointer, saved) {
  if (saved?.sequence === pointer.sequence && saved.hash !== pointer.hash) {
    setNavigationStatus({ publicationConflict: true })
    throw new Error('Campus version conflict. Publish the correction with a higher sequence.')
  }
}

async function fetchStaticSnapshot(timeoutMs) {
  const { res, json: pointer } = await timedJSON('/data/version.json', { cache: 'no-cache' }, timeoutMs)
  if (!res.ok) throw httpError('Campus version: HTTP ' + res.status, res.status)
  if (res.headers.get('X-SSN-Snapshot-Source') === 'sw-cache') throw httpError('Campus version served from the offline cache.', 0)
  if (!validPointer(pointer)) throw new Error('Unsupported or invalid campus version')
  const previous = staticSnapshot?.pointer
  // An older version (for example after a dashboard rollback) is not an
  // error: keep the saved copy and do not count a failure.
  if (previous && pointer.sequence < previous.sequence) return false
  checkSequence(pointer, previous)
  if (pointer.sequence === previous?.sequence) return false
  let data = staticSnapshot?.data
  if (pointer.hash !== previous?.hash) {
    data = await timedFetch('/data/' + pointer.file, {}, timeoutMs, async response => {
      if (!response.ok) throw httpError('Campus snapshot: HTTP ' + response.status, response.status)
      const bytes = await response.arrayBuffer()
      if (globalThis.crypto?.subtle) {
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
        const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
        if (hash !== pointer.hash) throw new Error('Campus snapshot hash does not match the version')
      }
      return JSON.parse(new TextDecoder().decode(bytes))
    })
  }
  if (!validStaticData(pointer, data)) throw new Error('Invalid campus snapshot')
  const saved = { pointer, data, fetchedAt: Date.now() }
  try {
    // The deadline is shared when storage is available. Also guard durable
    // writes when a tab has to refresh without shared scheduling.
    await idbUpdate(STORE_BUNDLE_CACHE, staticSnapshotKey, current => {
      const previous = current?.data
      if (!validPointer(previous?.pointer) || !validStaticData(previous.pointer, previous.data) ||
          previous.pointer.sequence < pointer.sequence) {
        return { data: saved, cachedAt: saved.fetchedAt }
      }
    })
  } catch { /* Keep the current session usable when storage is denied. */ }
  const latest = await getCachedBundleResource(staticSnapshotKey)
  const durableIsCurrent = validPointer(latest?.pointer) && latest.pointer.sequence >= pointer.sequence &&
    validStaticData(latest.pointer, latest.data)
  if (durableIsCurrent) checkSequence(pointer, latest.pointer)
  await applyStaticSnapshot(durableIsCurrent ? latest : saved)
  return true
}

async function fetchLive(name, timeoutMs) {
  const def = DATASETS[name]
  if (!def.live) throw new Error(`no live fallback for ${name}`)
  if (def.live === 'derive-from-events') {
    const cachedSchedule = mem.schedule || await hydrate('schedule')
    const events = cachedSchedule ? cachedSchedule.data : await liveJSON('/api/events', timeoutMs)
    const data = events
      .filter((e) => e.poster_url || (e.photo_urls || []).length)
      .map((e) => ({ event_id: e.id, poster_url: e.poster_url || '', photo_urls: e.photo_urls || [] }))
    return { data, version: 0, meta: { live: !cachedSchedule }, source: cachedSchedule ? 'cache' : 'live', revalidated: !cachedSchedule }
  }
  return { data: await liveJSON(def.live, timeoutMs), version: 0, meta: { live: true }, source: 'live' }
}

// ── state ─────────────────────────────────────────────────────────────────
async function hydrate(name, update = false) {
  const def = DATASETS[name]
  const [data, meta] = await Promise.all([
    getCachedBundleResource(def.idbKey),
    getCachedBundleResource(`snapshot-meta:${name}`),
  ])
  if (!data || !validShape(name, data)) return undefined
  // Raw data written by the pre-W2 api.js has no meta record: treat as old (fetchedAt 0) but usable.
  const saved = { data, version: meta?.version ?? 0, fetchedAt: meta?.fetchedAt ?? 0, meta: meta?.meta ?? {}, source: 'cache' }
  if (name === 'locations' && LOCATIONS_VERSION) saved.meta = { ...saved.meta, bakedVersion: await hashJSON(data) }
  const current = mem[name]
  if (!current || (update && saved.version >= current.version && saved.fetchedAt > current.fetchedAt)) {
    mem[name] = saved
    if (update) {
      if (name === 'closures') setNavigationStatus({ closuresSyncedAt: saved.fetchedAt })
      if (!current || current.version !== saved.version) notify(name, data)
    }
  }
  return mem[name]
}

function notify(name, data) {
  listeners[name]?.forEach(fn => { try { fn(clone(data)) } catch { /* listener errors must not break loading */ } })
}

async function applyStaticSnapshot(saved) {
  if (saved.pointer.sequence <= (staticSnapshot?.pointer.sequence ?? 0)) return
  const previous = staticSnapshot
  staticSnapshot = saved
  const changed = previous?.pointer.hash !== saved.pointer.hash
  const writes = []
  for (const name of bundleNames) {
    const { data, version, meta } = saved.data[name]
    const { fetchedAt } = saved
    mem[name] = { data, version, meta, fetchedAt, source: 'snapshot' }
    // Keep the existing per-view cache available to clients on the old release.
    if (changed) writes.push(cacheBundleResource(DATASETS[name].idbKey, data))
    writes.push(cacheBundleResource('snapshot-meta:' + name, { version, fetchedAt, meta }))
  }
  setNavigationStatus({ closuresSyncedAt: saved.fetchedAt, publicationConflict: false })
  if (changed) for (const name of bundleNames) notify(name, mem[name].data)
  await Promise.all(writes)
}

function commit(name, res, writes = []) {
  if (!validShape(name, res.data)) throw new Error(`${name}: unexpected data shape`)
  const cur = mem[name]
  const now = res.revalidated === false ? 0 : Date.now()
  if (cur && res.revalidated === false) return cur
  if (cur && res.version && cur.version && res.version < cur.version) {
    // Older versions do not renew freshness.
    return cur
  }
  if (cur && res.version && res.version === cur.version) {
    cur.fetchedAt = now            // unchanged
    if (name === 'closures') setNavigationStatus({ closuresSyncedAt: now })
    writes.push(cacheBundleResource(`snapshot-meta:${name}`, { version: cur.version, fetchedAt: now, meta: cur.meta }))
    return cur
  }
  const st = { data: res.data, version: res.version, fetchedAt: now, meta: res.meta, source: res.source }
  mem[name] = st
  if (name === 'closures') setNavigationStatus({ closuresSyncedAt: st.fetchedAt })
  const def = DATASETS[name]
  writes.push(cacheBundleResource(def.idbKey, st.data))
  writes.push(cacheBundleResource(`snapshot-meta:${name}`, { version: st.version, fetchedAt: st.fetchedAt, meta: st.meta }))
  notify(name, st.data)
  return st
}

function canRefreshBundle() {
  return (typeof document === 'undefined' || document.visibilityState !== 'hidden') &&
    (typeof navigator === 'undefined' || navigator.onLine !== false)
}

function normalizeBundleState(shared) {
  if (!shared || !Number.isInteger(shared.failures) || shared.failures < 0) {
    return initialBundleState
  }
  const now = Date.now()
  const { maximumBackoffMs, jitter, claimMs, manualIntervalMs } = SNAPSHOT_REFRESH
  const deadline = (value, limit) => Number.isFinite(value) && value >= 0 && value <= now + limit ? value : now
  return {
    ...shared,
    nextAllowedAt: deadline(shared.nextAllowedAt, maximumBackoffMs * (1 + jitter)),
    claimUntil: deadline(shared.claimUntil, claimMs),
    manualAllowedAt: deadline(shared.manualAllowedAt, manualIntervalMs),
  }
}

function readBundleState() {
  if (!sharedStorageAvailable) return bundleState
  let raw
  try {
    raw = localStorage.getItem(SNAPSHOT_REFRESH.storageKey)
  } catch {
    sharedStorageAvailable = false
    return bundleState
  }
  let shared
  try { shared = JSON.parse(raw) } catch { /* Discard invalid stored JSON. */ }
  bundleState = normalizeBundleState(shared)
  return bundleState
}

function saveBundleState(state) {
  bundleState = state
  if (!sharedStorageAvailable) return
  try { localStorage.setItem(SNAPSHOT_REFRESH.storageKey, JSON.stringify(state)) }
  catch { sharedStorageAvailable = false }
}

function jitteredDelay(interval) {
  const { jitter, maximumBackoffMs } = SNAPSHOT_REFRESH
  return Math.min(maximumBackoffMs, interval * (1 + jitter * (2 * Math.random() - 1)))
}

function scheduleBundle(next, stopped = false) {
  clearTimeout(bundleTimer)
  if (!canRefreshBundle() || stopped) return
  bundleTimer = setTimeout(resumeBundle, Math.max(0, next - Date.now()))
  bundleTimer.unref?.()
}

function resumeBundle() {
  clearTimeout(bundleTimer)
  if (canRefreshBundle()) refreshBundle().catch(() => {})
}

async function hydrateBundle() {
  const saved = await getCachedBundleResource(staticSnapshotKey)
  if (validPointer(saved?.pointer) && Number.isFinite(saved?.fetchedAt) && validStaticData(saved.pointer, saved.data)) {
    await applyStaticSnapshot(saved)
  } else if (!staticSnapshot) {
    await Promise.all(bundleNames.map(name => hydrate(name, true)))
  }
}

function planBundleAttempt(shared, force, opening, claim) {
  if (!canRefreshBundle()) return {}
  const { openFreshMs, intervalMs, claimMs, manualIntervalMs } = SNAPSHOT_REFRESH
  const now = Date.now()
  const newest = Math.max(...bundleNames.map(name => mem[name]?.fetchedAt || 0))

  if (force && now < shared.manualAllowedAt) return {}
  if (shared.stopped && (opening || force)) {
    shared = { ...shared, failures: 0, stopped: false }
  }
  if (shared.stopped || (!force && now < shared.nextAllowedAt) || now < (shared.claimUntil || 0)) {
    return { shared, wakeAt: Math.max(shared.nextAllowedAt, shared.claimUntil || 0) }
  }
  if (!force && opening && newest && now - newest < openFreshMs) {
    return { shared, wakeAt: newest + Math.max(openFreshMs, jitteredDelay(intervalMs)) }
  }
  return { now, state: {
    ...shared, nextAllowedAt: now + jitteredDelay(intervalMs),
    manualAllowedAt: force ? now + manualIntervalMs : shared.manualAllowedAt,
    claim, claimUntil: claim ? now + claimMs : undefined,
  } }
}

async function attemptBundle({ force, locked }) {
  if (!canRefreshBundle()) return
  const opening = bundleOpening
  bundleOpening = false
  const { retryBaseMs, maximumFailures, timeoutMs, storageKey } = SNAPSHOT_REFRESH
  const claim = locked ? undefined : crypto.randomUUID()
  const shared = readBundleState()
  let durable = !locked && sharedStorageAvailable
  let plan
  if (durable) {
    try {
      // localStorage alone cannot make the read/claim atomic across tabs.
      await idbUpdate(STORE_BUNDLE_CACHE, storageKey, previous => {
        const current = previous ? normalizeBundleState(previous) : readBundleState()
        plan = planBundleAttempt(current, force, opening, claim)
        return plan.state || (plan.shared && plan.shared.stopped !== current.stopped ? plan.shared : undefined)
      })
    } catch { durable = false }
  }
  if (!durable) plan = planBundleAttempt(shared, force, opening, claim)
  if (!plan.state) {
    if (plan.shared && plan.shared.stopped !== shared.stopped) saveBundleState(plan.shared)
    if (plan.wakeAt !== undefined) scheduleBundle(plan.wakeAt, plan.shared.stopped)
    return
  }
  const { now, state } = plan
  const { nextAllowedAt, manualAllowedAt } = state
  saveBundleState(state)
  if (!locked && !durable && readBundleState().claim !== claim) {
    scheduleBundle(bundleState.nextAllowedAt, bundleState.stopped)
    return
  }
  if (!canRefreshBundle()) return

  let outcome
  try {
    const applied = await fetchStaticSnapshot(timeoutMs)
    reportPublicReachability()
    lastBundleError = undefined
    outcome = { nextAllowedAt, manualAllowedAt, failures: 0, stopped: false, savedAt: applied ? Date.now() : state.savedAt }
  } catch (error) {
    lastBundleError = error
    reportSynchronizationFailure()
    const failures = state.failures + 1
    outcome = {
      nextAllowedAt: now + jitteredDelay(retryBaseMs * 2 ** (failures - 1)),
      manualAllowedAt, failures, stopped: failures >= maximumFailures, savedAt: state.savedAt,
    }
    throw error
  } finally {
    if (outcome && durable) {
      const saved = await idbUpdate(STORE_BUNDLE_CACHE, storageKey,
        previous => previous?.claim === claim ? outcome : undefined).catch(() => undefined)
      if (saved || readBundleState().claim === claim) saveBundleState(outcome)
    } else if (outcome && (locked || readBundleState().claim === claim)) {
      saveBundleState(outcome)
    }
    const current = readBundleState()
    scheduleBundle(current.nextAllowedAt, current.stopped)
  }
}

function refreshBundle(force = false) {
  if (bundleInFlight) return bundleInFlight
  if (!bundleOpened) {
    bundleOpened = true
    globalThis.window?.addEventListener('online', resumeBundle)
    globalThis.window?.addEventListener('offline', resumeBundle)
    globalThis.document?.addEventListener('visibilitychange', resumeBundle)
    globalThis.window?.addEventListener('storage', event => {
      if (event.key !== SNAPSHOT_REFRESH.storageKey) return
      const previousSavedAt = bundleState.savedAt
      const state = readBundleState()
      if (state.savedAt && state.savedAt !== previousSavedAt) hydrateBundle().catch(() => {})
      scheduleBundle(state.nextAllowedAt, state.stopped)
    })
  }
  if (!canRefreshBundle()) return Promise.resolve()
  bundleInFlight = (async () => {
    await hydrateBundle()
    const locks = globalThis.navigator?.locks
    if (!locks) return attemptBundle({ force, locked: false })
    return locks.request(SNAPSHOT_REFRESH.storageKey, { ifAvailable: true }, lock => {
      if (lock) return attemptBundle({ force, locked: true })
      const state = readBundleState()
      // A winner publishes its deadline and result via storage events. A
      // short lease also gives us a wake-up if it closes before publishing.
      scheduleBundle(Math.max(state.nextAllowedAt, Date.now() + SNAPSHOT_REFRESH.claimMs), state.stopped && !bundleOpening)
    })
  })().finally(() => { bundleInFlight = undefined })
  return bundleInFlight
}

function revalidate(name, timeoutMs = 6000) {
  if (inflight[name]) return inflight[name]
  inflight[name] = (async () => {
    try {
      let res
      try {
        res = await fetchSnapshot(name, timeoutMs)
      } catch (error) {
        // Keep usable data on a split-host snapshot outage. Empty schedules
        // are valid caches.
        // Hydrate here too: a subscriber can refresh before the first getter.
        const cached = mem[name] || await hydrate(name)
        if (cached || (COMBINED && DATASETS[name].baked)) throw error
        res = await fetchLive(name, timeoutMs)
      }
      return commit(name, res)
    } catch (error) {
      reportSynchronizationFailure()
      throw error
    } finally {
      delete inflight[name]
    }
  })()
  return inflight[name]
}

async function load(name) {
  const def = DATASETS[name]
  const combined = COMBINED && !def.baked
  if (combined && !mem[name]) await hydrateBundle()
  const st = mem[name] || (!combined && await hydrate(name))
  if (def.baked && LOCATIONS_VERSION) {
    // A new deployment can add venue IDs that the previous list cannot
    // validate against its graph. Load the matching list before graph startup.
    if (st && (st.meta.bakedVersion === LOCATIONS_VERSION || globalThis.navigator?.onLine === false)) return st
    return revalidate(name, 8000).catch(error => {
      if (st) return st
      throw error
    })
  }
  if (combined && st) {
    if (!bundleOpened) refreshBundle().catch(() => {})
    return st
  }
  const age = st ? Date.now() - st.fetchedAt : Infinity
  if (st && age < def.ttl) return st
  if (st) {
    // All public pages use known-good data immediately. Snapshot subscriptions
    // refresh it independently without a per-dataset API request
    // when this dataset is already available, however old the cache is.
    if (typeof navigator === 'undefined' || navigator.onLine !== false) revalidate(name).catch(() => {})
    return st
  }
  if (name === 'closures') {
    try {
      const { res, json } = await timedJSON('/data/closures.json')
      if (!res.ok) throw new Error('No bootstrap road status')
      if (combined && mem[name]) return mem[name]
      const initial = commit(name, { data: json, version: 0, meta: { bootstrap: true }, source: 'bootstrap', revalidated: false })
      if (combined) refreshBundle().catch(() => {})
      else revalidate(name).catch(() => {})
      return initial
    } catch { /* No build-time status: bootstrap from the live snapshot/API. */ }
  }
  if (combined) {
    if (!bundleOpened || bundleInFlight) await refreshBundle()
    if (mem[name]) return mem[name]
    throw lastBundleError || httpError('Campus data is temporarily unavailable.', 503)
  }
  return revalidate(name, 8000)
}

/** Successful admin writes expire, but never discard, public copies. This
 *  invalidates this browser's IndexedDB without bypassing the refresh budget. */
export function noteAdminMutation(path, method) {
  // Writes do not change the Cloudflare static release.
  if (COMBINED) return
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(method?.toUpperCase())) return
  const pathname = path.split('?')[0]
  const names = pathname === '/api/admin/snapshots/publish'
    ? (path.includes('?') ? [new URLSearchParams(path.split('?')[1]).get('name')].filter(name => DATASETS[name])
      : ['schedule', 'posters', 'closures', 'menus'])
    : pathname.startsWith('/api/admin/events') ? ['schedule', 'posters']
    : pathname.startsWith('/api/admin/road-segments') ? ['closures']
    : /^\/api\/admin\/locations\/[^/]+\/menu$/.test(pathname) ? ['menus'] : []
  for (const name of names) {
    // Non-blocking storage invalidation, never a new live API call on a write.
    ;(async () => {
      const st = mem[name] || await hydrate(name)
      if (!st) return
      st.fetchedAt = 0
      await cacheBundleResource(`snapshot-meta:${name}`, { version: st.version, fetchedAt: 0, meta: st.meta })
    })().catch(() => {})
  }
}

// ── public API ────────────────────────────────────────────────────────────
export async function getLocations(category) {
  const list = clone((await load('locations')).data)
  if (!category) return list
  const c = category.toLowerCase()
  return list.filter((l) => (l.category || '').toLowerCase() === c)
}

/** One venue by id. The validated destination list is authoritative. */
export async function getLocation(id) {
  const found = (await load('locations')).data.find((l) => l.id === id)
  if (found) return clone(found)
  throw httpError('Campus destination not found.', 404)
}

/** The raw walkway graph. Shared object (large): treat as read-only. */
export async function getGraph() {
  return loadGraph(await getLocations())
}

/** Same array as GET /api/events (verified events, `location` = {id,name,lat,lng}). */
// The admin switch that removes the events schedule arrives with the published
// snapshot. Until one is read, the value baked into this build applies.
export function isScheduleOff() {
  const meta = mem.schedule?.meta
  return !meta || meta.live ? import.meta.env.SCHEDULE_OFF === true : meta.off === true
}

export async function getSchedule({ fest, date } = {}) {
  let list = clone((await load('schedule')).data)
  if (fest) list = list.filter((e) => (e.fest || '').toLowerCase() === fest.toLowerCase())
  if (date) list = list.filter((e) => e.date === date)
  return list
}

/** Ask Campus reads the public cache without starting a refresh or a live API request. */
export async function getSavedCampusContent() {
  if (!mem.schedule) await hydrateBundle()
  return {
    places: mem.locations?.data || [],
    schedule: mem.schedule?.data,
    closures: mem.closures?.data,
    savedAt: mem.schedule?.fetchedAt || mem.closures?.fetchedAt || 0,
  }
}

/** Same object as GET /api/events/{id}: location is the full venue row. 404 error if unknown. */
export async function getEvent(id, { refresh = false } = {}) {
  // An explicit Retry bypasses the memory TTL, but still obeys the cached-data
  // protection in revalidate(). Subscription callbacks never force a refresh.
  if (refresh) await (COMBINED ? refreshBundle(true) : revalidate('schedule')).catch(() => {})
  const ev = (await load('schedule')).data.find((e) => e.id === id)
  // An absent ID does not trigger a separate event API request. Newly
  // published events arrive through the schedule subscription.
  if (!ev) throw httpError('This event is not in the published schedule. It may be awaiting approval or have been removed.', 404)
  const out = clone(ev)
  try {
    const venue = (await load('locations')).data.find((l) => l.id === ev.location_id)
    if (venue) out.location = clone(venue)
  } catch { /* keep the minimal location */ }
  return out
}

/** Same array as GET /api/road-segments. */
export async function getClosures() {
  const st = await load('closures')
  setNavigationStatus({ closuresSyncedAt: st.fetchedAt })
  return clone(st.data)
}

/** { [venueId]: { [YYYY-MM-DD]: menuRow } }; new snapshots include all upcoming uploads. */
export async function getMenus() {
  return clone((await load('menus')).data)
}

/** Same result/rejection as GET /api/locations/{id}/menu: a menu row, or an Error with .status 404. */
export async function getVenueMenu(venueId, date) {
  const d = date || campusDay()
  let st
  try { st = await load('menus') } catch { st = null }
  const coversDate = state => {
    const { date_from: from, date_to: to, future_complete: complete } = state?.meta || {}
    return !!(from && d >= from && (complete === true || (to && d <= to)))
  }
  // If an expired snapshot triggers a refresh, await that shared snapshot read
  // before deciding whether the new publisher has extended coverage.
  if (st && !coversDate(st) && inflight.menus) {
    try { st = await inflight.menus } catch { /* Keep the usable cached snapshot. */ }
  }
  if (st && coversDate(st)) {
    const row = st.data?.[venueId]?.[d]
    if (row) return clone(row)
    throw httpError("Today's menu has not been uploaded.", 404)
  }
  if (st) throw httpError('Menu information for this date is not available in the published snapshot yet.', 503)
  if (COMBINED) throw lastBundleError || httpError('Campus menu data is temporarily unavailable.', 503)
  // Retain the first-visit recovery path only when there is no usable cache.
  return liveJSON(`/api/locations/${encodeURIComponent(venueId)}/menu?date=${encodeURIComponent(d)}`)
}

/** [{event_id, poster_url, photo_urls}] for verified events that have images. */
export async function getPosters() {
  return clone((await load('posters')).data)
}

/** Event QR URLs are same-origin in the Cloudflare build. Split-host builds
 *  can use a configured snapshot host or the API base. */
export function qrUrl(eventId) {
  if (COMBINED) return `/api/events/${encodeURIComponent(eventId)}/qr`
  if (SNAP_BASE) return `${SNAP_BASE}/qr/${encodeURIComponent(eventId)}.png`
  return `${API_BASE}/api/events/${encodeURIComponent(eventId)}/qr`
}

/** Called with a fresh copy of the data whenever a background refresh actually changed it. */
export function subscribe(name, fn) {
  if (!DATASETS[name]) throw new Error(`unknown dataset ${name}`)
  ;(listeners[name] ||= new Set()).add(fn)
  if (!COMBINED && !DATASETS[name].baked && !refreshTimers[name]) {
    const refresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      revalidate(name).catch(() => {})
    }
    const timer = setInterval(refresh, DATASETS[name].ttl)
    timer.unref?.() // SSR verification must not be kept alive by a browser poll.
    refreshTimers[name] = { timer, refresh }
    if (typeof window !== 'undefined') window.addEventListener('online', refresh)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', refresh)
  }
  return () => {
    listeners[name].delete(fn)
    if (!listeners[name].size && refreshTimers[name]) {
      const { timer, refresh } = refreshTimers[name]
      clearInterval(timer)
      if (typeof window !== 'undefined') window.removeEventListener('online', refresh)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', refresh)
      delete refreshTimers[name]
    }
  }
}

/** An old cache is sufficient to show the app while health/network refreshes run. */
export async function hasCachedBootData() {
  const entries = await Promise.all(['locations', 'closures', 'schedule'].map(name => mem[name] || hydrate(name)))
  return entries.some(Boolean)
}

/** Warm everything the home screen needs; never rejects. */
export function prefetchAll() {
  return Promise.allSettled([getGraph(), ...['locations', 'closures', 'schedule'].map(load)])
}

/** Test/debug helper. */
export function _state() { return mem }
