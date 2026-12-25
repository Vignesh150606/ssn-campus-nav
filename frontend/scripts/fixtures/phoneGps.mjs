// Browser-test helpers: a hand-driven phone GPS and a view of the drawn route.
export async function controlGps(context) {
  await context.addInitScript(() => {
    const watchers = []
    navigator.geolocation.watchPosition = success => watchers.push(success)
    navigator.geolocation.getCurrentPosition = () => {}
    navigator.geolocation.clearWatch = () => {}
    window.__watchers = watchers
    window.__fix = (latitude, longitude, accuracy) =>
      watchers.at(-1)({ coords: { latitude, longitude, accuracy, speed: null, heading: null }, timestamp: Date.now() })
  })
}

export async function startTracking(page) {
  const locate = page.locator('.location-btn')
  if ((await locate.innerText()).includes('My location')) await locate.click()
  await page.waitForFunction(() => window.__watchers.length > 0)
}

export const fix = (page, [latitude, longitude], accuracy = 8) =>
  page.evaluate(args => window.__fix(...args), [latitude, longitude, accuracy])

// Leaflet keeps no DOM handle, so find the map through React and read the
// longest line on it: that is the full planned route.
export const mapView = page => page.evaluate(() => {
  const element = document.querySelector('.leaflet-container')
  const root = document.getElementById('root')
  const stack = [root[Object.keys(root).find(key => key.startsWith('__reactContainer'))].stateNode.current]
  const isMap = value => value && typeof value.getCenter === 'function' && value._container === element
  let map
  while (stack.length && !map) {
    const fiber = stack.pop()
    const found = [fiber.memoizedProps?.value?.map, fiber.memoizedProps?.value]
    for (let state = fiber.memoizedState, i = 0; state && i < 60; state = state.next, i++) {
      found.push(state.memoizedState, state.memoizedState?.current, state.memoizedState?.map)
    }
    map = found.find(isMap)
    if (fiber.child) stack.push(fiber.child)
    if (fiber.sibling) stack.push(fiber.sibling)
  }
  let line = []
  map.eachLayer(layer => {
    const points = layer.getLatLngs?.().flat()
    if (points && points.length > line.length) line = points
  })
  const center = map.getCenter()
  const coords = point => point ? [point.lat, point.lng] : null
  return { bearing: map.getBearing?.() ?? 0, start: coords(line[0]), end: coords(line.at(-1)), path: line.map(({ lat, lng }) => ({ lat, lng })), center: coords(center) }
})

export const near = (a, b) => Boolean(a && Math.abs(a[0] - b[0]) < 0.0003 && Math.abs(a[1] - b[1]) < 0.0003)
