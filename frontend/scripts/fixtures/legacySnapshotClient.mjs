// The old app reads the live Worker bundle and reloads on an updated controller.
let hadController = Boolean(navigator.serviceWorker.controller)
navigator.serviceWorker.addEventListener('controllerchange', () => {
  if (hadController) window.location.reload()
  hadController = true
})
await navigator.serviceWorker.register('/sw.js')
const response = await fetch('/snapshots/campus.json')
const snapshot = await response.json()
document.querySelector('main').textContent = snapshot.schedule.data[0].name
