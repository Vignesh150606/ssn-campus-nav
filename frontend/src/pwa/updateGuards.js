const RELOAD_KEY = 'ssn-preload-reload-at'
let navigationActive = false
let pendingReload = false
let refreshing = false
let handoff
let applyOnForeground = false

function reloadWhenIdle() {
  if (!pendingReload || navigationActive || refreshing) return
  refreshing = true
  window.location.reload()
}

function showUpdateReady() {
  let notice = document.getElementById('campus-update-ready')
  if (notice) return
  notice = document.createElement('div')
  notice.id = 'campus-update-ready'
  notice.className = 'pwa-update-notice'
  notice.setAttribute('role', 'status')
  document.body.append(notice)
  notice.textContent = 'Update ready. It will apply the next time you open Campus Navigator.'
}

window.addEventListener('campus:navigation-state', event => {
  navigationActive = event.detail.active
  reloadWhenIdle()
})

window.addEventListener('vite:preloadError', event => {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0)
    if (Date.now() - last < 30_000) return
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
  } catch { return }
  event.preventDefault()
  pendingReload = true
  reloadWhenIdle()
})

export function watchCampusWorker(registration) {
  let updateCheck
  const serviceWorker = navigator.serviceWorker
  let previousController = serviceWorker.controller
  let needsNewShell = false
  let replyPort
  const observeWaiting = () => {
    if (!serviceWorker.controller || !registration.waiting) return
    showUpdateReady()
    if (!applyOnForeground || navigationActive || document.visibilityState !== 'visible') return
    // Only opt in to immediate activation when the current worker (and its
    // app shell) shipped the guarded update flow. Legacy tabs auto-reload on
    // activation, so their replacement must wait for them to close.
    replyPort?.close()
    const controller = serviceWorker.controller
    const { port1, port2 } = new MessageChannel()
    replyPort = port1
    port1.onmessage = event => {
      port1.close()
      if (controller !== serviceWorker.controller || event.data?.type !== 'SSN_GUARDED_UPDATE') return
      if (!applyOnForeground || navigationActive || document.visibilityState !== 'visible' || !registration.waiting) return
      handoff = registration.waiting
      handoff.postMessage({ type: 'SKIP_WAITING' })
    }
    controller.postMessage({ type: 'SSN_CAN_ACTIVATE_SAFELY' }, [port2])
  }
  serviceWorker.addEventListener('controllerchange', () => {
    const previous = previousController
    previousController = serviceWorker.controller
    if (!previous || !previousController || previous === previousController) return
    const selected = handoff === previousController
    handoff = undefined
    needsNewShell = true
    if (selected && !navigationActive && document.visibilityState === 'visible') {
      pendingReload = true
      reloadWhenIdle()
    } else showUpdateReady()
  })
  function watchInstall(worker) {
    worker?.addEventListener('statechange', observeWaiting)
    observeWaiting()
  }
  registration.addEventListener('updatefound', () => watchInstall(registration.installing))
  watchInstall(registration.installing)

  function foreground() {
    if (document.visibilityState !== 'visible') {
      applyOnForeground = false
      replyPort?.close()
      return
    }
    applyOnForeground = !navigationActive
    if (applyOnForeground && needsNewShell) {
      pendingReload = true
      reloadWhenIdle()
      return
    }
    if (registration.waiting) observeWaiting()
    else if (!updateCheck) {
      updateCheck = registration.update().catch(() => {}).finally(() => { updateCheck = undefined })
    }
  }
  document.addEventListener('visibilitychange', foreground)
  if (registration.waiting) foreground()
}
