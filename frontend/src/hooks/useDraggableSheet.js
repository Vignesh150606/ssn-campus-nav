/**
 * useDraggableSheet — Phase 4.2.2: draggable 3-snap-point bottom sheet.
 *
 * Presentation layer ONLY. This hook never reads or writes navigation,
 * GPS, tracking, or routing state — it only positions a DOM node.
 *
 * Every frame (drag or animated snap) writes exactly two things, both via
 * direct DOM mutation instead of React state, so dragging never triggers a
 * re-render:
 *   1. `transform: translate3d(0, y, 0)` on the sheet — compositor-only,
 *      no layout reflow, so 60fps holds even on mid-range phones.
 *   2. the `--sheet-h` CSS custom property on <html> — the SAME variable
 *      `useElementHeightVar` already writes for the other (non-draggable)
 *      sheets, so the existing floating-control CSS
 *      (`bottom: calc(var(--sheet-h) + gap)`) tracks this sheet with zero
 *      changes and the identical animation curve, satisfying "floating
 *      controls follow the same animation curve as the sheet" for free.
 *
 * React state (`tier`) only updates once a drag/animation settles, so
 * conditional content (which of the 3 tiers' markup is mounted) doesn't
 * thrash mid-gesture.
 *
 * Priority 1 (Phase 4.4) — root cause of "Exit / map controls
 * overlap the sheet in certain tiers": Home.jsx mounts THREE of these
 * (nav / route-preview / browse), and React's rules of hooks mean all
 * three are always live — only one sheet's DOM is ever rendered at a
 * time, but all three instances' effects can still fire. Since every
 * instance wrote the SAME shared `--sheet-h` var unconditionally,
 * whichever sheet's own peeks/tier last changed (e.g. a background
 * sheet recomputing on a viewport resize while a different sheet is the
 * one actually visible) silently overwrote the height the floating
 * controls were anchored to, even though its own DOM wasn't on screen.
 * The `active` flag below scopes each instance's writes to only the
 * currently-visible sheet, and re-asserts its own height the instant it
 * becomes active — so a stale value left by whichever sheet was active
 * before is corrected immediately rather than waiting for that new
 * sheet's next drag/resize.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

const EASE_OUT_CUBIC = t => 1 - Math.pow(1 - t, 3)
const SNAP_ANIM_MS = 280
const DRAG_ACTIVATE_PX = 4        // ignore sub-pixel jitter before committing to a drag
const VELOCITY_FLING_PX_MS = 0.5  // fast flick threshold

export function useDraggableSheet(snapPeeks, initialTier = 'collapsed', active = true, boxHeight, forceZero = false, capTop = false) {
  const nodeRef        = useRef(null)   // current sheet DOM node (was sheetRef; see sheetRef below)
  const roRef           = useRef(null)  // current ResizeObserver instance, torn down/rebuilt per node
  const rafRef         = useRef(null)
  const peekRef        = useRef(snapPeeks[initialTier])
  const dragRef        = useRef(null)   // { startY, startPeek, lastY, lastT, v, active }
  const tiersRef       = useRef(snapPeeks)
  const listenersRef   = useRef(null)   // { move, up } while a drag is in progress

  // Keep the ref in sync with the latest peeks without touching it during
  // render (refs must only be read/written in effects or event handlers).
  useEffect(() => { tiersRef.current = snapPeeks }, [snapPeeks])

  const [tier, setTier]         = useState(initialTier)
  const [dragging, setDragging] = useState(false)

  // Priority 1 (Phase 4.8) root-cause fix — proven via runtime instrumentation
  // (real Chrome, real drag, getBoundingClientRect vs --sheet-h at every
  // frame): `maxH` here is the pivot for `translateY = maxH - peek`, so it
  // must equal the sheet's TRUE, current CSS box height (`height: 86dvh` for
  // the nav sheet, `70dvh` for preview/browse) — that's the only thing
  // translateY is actually measured against. It used to be inferred as
  // `Math.max(collapsed, half, full)` in JS, which is only correct if the
  // caller's peeks were computed from the exact same number the CSS `dvh`
  // resolves to at that instant — two independent sources (a JS-sampled
  // `window.innerHeight` snapshot vs. the browser's own live dynamic-
  // viewport value) that are assumed equal but aren't guaranteed to be,
  // especially right after mobile browser chrome (address bar) shows or
  // hides. Each caller having to pass a hand-computed `boxHeight` that
  // "must be kept in sync" with a CSS literal elsewhere is exactly the
  // kind of duplicated-constant drift that caused this — the nav sheet
  // got an explicit fix for its own specific case (capped `full` tier),
  // but the same fragility was still there for every other sheet, and is
  // the confirmed cause of the "large empty black space below a correctly
  // -collapsed preview sheet" report: the JS-assumed pivot ended up taller
  // than the CSS box's real height, so the peek window exposed more of
  // the (transform-invisible) box than the mounted collapsed-tier content
  // actually filled.
  //
  // Root-cause redesign: instead of computing the pivot from peeks at all,
  // measure the sheet's own rendered box height directly via
  // ResizeObserver — the one thing that's guaranteed to equal whatever the
  // CSS height resolves to right now, on this device, including every
  // future dvh-vs-viewport edge case neither of us has hit yet. `boxHeight`
  // is kept as an optional hint used only for the very first frame (before
  // the observer's first callback has fired) so callers that already pass
  // it (avoiding a one-frame flash) keep working unchanged; once real
  // measurements arrive they take over completely and self-correct for
  // any drift, for every sheet, not just the ones a caller remembered to
  // special-case.
  const [measuredBoxHeight, setMeasuredBoxHeight] = useState(null)
  const maxH = measuredBoxHeight ?? boxHeight ?? Math.max(snapPeeks.collapsed, snapPeeks.half, snapPeeks.full)

  // Bug fix — root cause of "Home UI (tracking button / sheet
  // height) doesn't restore after Exit Navigation": this used to be a
  // `useRef` node + a `useEffect(..., [])` that bound the ResizeObserver
  // ONCE, to whichever node was on `sheetRef.current` at Home's very first
  // render, and never rebound it. Home.jsx conditionally unmounts/remounts
  // this sheet's DOM every time `navMode` toggles (`{!navMode && (...)}`
  // wraps both the preview and browse sheets) — Home itself never
  // remounts, so that one-shot effect never re-ran. Exiting navigation
  // therefore always measured a permanently-detached node from before the
  // trip started, silently reintroducing the exact "JS-assumed pivot
  // drifts from the CSS box's real height" bug this ResizeObserver was
  // built to eliminate (see the Phase 4.8 comment above) — just triggered
  // by a remount instead of a dvh change. It also meant the nav sheet's
  // own observer never attached at all, since its node is null on Home's
  // first render (navMode starts false) and never gets a second attempt.
  // A callback ref re-fires on every attach/detach, so it self-heals on
  // every remount, not just the first mount — the same fix
  // `useElementHeightVar` (driving `--recenter-h`) already uses for this
  // identical scenario; see that hook's header comment.
  const sheetRef = useCallback((node) => {
    if (roRef.current) { roRef.current.disconnect(); roRef.current = null }
    nodeRef.current = node
    if (!node) { setMeasuredBoxHeight(null); return }
    if (typeof ResizeObserver === 'undefined') return
    // Measure synchronously so there's no one-frame flash waiting on the
    // observer's first async callback (mirrors useElementHeightVar).
    setMeasuredBoxHeight(Math.round(node.getBoundingClientRect().height))
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const h = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect?.height
        if (h > 0) setMeasuredBoxHeight(Math.round(h))
      }
    })
    ro.observe(node)
    roRef.current = ro
  }, [])

  // Belt-and-braces: disconnect if Home itself ever unmounts while a node
  // is still attached (the callback ref above already handles every
  // ordinary attach/detach/remount).
  useEffect(() => () => { roRef.current?.disconnect() }, [])

  const activeRef = useRef(active)
  useEffect(() => { activeRef.current = active }, [active])

  const applyPeek = useCallback((peek) => {
    peekRef.current = peek
    const node = nodeRef.current
    if (node) node.style.transform = `translate3d(0, ${Math.round(maxH - peek)}px, 0)`
    // Priority 1 (Phase 4.4): only the currently-active/visible sheet is
    // allowed to drive the shared --sheet-h var — see file header comment.
    //
    // Bug fix (production UX hardening, round 2) — the forceZero effect
    // below patches ONE specific known cause (Home.jsx's .empty CSS
    // class), but the report that the zoom control still goes
    // stale after other transitions (e.g. viewing a location) means
    // there's at least one more case forceZero doesn't cover. Rather than
    // chase down and individually wire every CSS rule that can shrink a
    // sheet's real box, clamp --sheet-h to `maxH` — the box height this
    // hook is ALREADY accurately measuring via ResizeObserver for the
    // transform pivot above. peek is only ever meant to describe how much
    // of the sheet's OWN box is showing, so it can never legitimately
    // exceed that box's real current height; if it does, something
    // external shrank the box out from under this hook, and maxH is the
    // one source of truth that self-corrects for that automatically,
    // covering this case and any future one like it, not just the one
    // already diagnosed.
    if (activeRef.current) {
      document.documentElement.style.setProperty('--sheet-h', `${Math.round(Math.max(0, Math.min(peek, maxH)))}px`)
    }
  }, [maxH])

  // The instant maxH itself changes (a fresh real measurement replacing
  // the initial estimate, or the box genuinely resizing — e.g. dvh
  // changing as browser chrome shows/hides), re-apply the CURRENT peek
  // (not reset to the tier's nominal peek, so this never fights an
  // in-progress drag) against the corrected pivot.
  useEffect(() => {
    applyPeek(peekRef.current)
  }, [applyPeek])

  // The moment this instance becomes the active/visible sheet, immediately
  // re-assert ITS current height onto --sheet-h. Without this, a sheet that
  // just became active would leave whatever value the previously-active
  // sheet last wrote in place until its own next drag/tier/resize event.
  useEffect(() => {
    if (active) {
      document.documentElement.style.setProperty('--sheet-h', `${Math.round(Math.max(0, peekRef.current))}px`)
    }
  }, [active])

  // Bug fix (production UX hardening) — Home.jsx forces the browse
  // sheet's box to height:0 via a CSS class (.results-sheet.empty) when
  // there's nothing to show, but that's a CSS-only override this hook has
  // no way to know about — --sheet-h kept reporting whatever peek (e.g.
  // ~300px for the 'half' tier) was last committed, so .nav-recenter-control
  // and the zoom control, which both position themselves at
  // `bottom: calc(var(--sheet-h) + gap)`, kept floating that far above
  // the real (now zero-height) bottom edge instead of dropping down with
  // it. `forceZero` lets the caller tell this hook explicitly when that
  // external collapse is in effect, the same way `active` already scopes
  // who's allowed to write the shared var. Mirrors the `active`-flip
  // effect above: fires the moment forceZero changes, and restores the
  // tier's real peek automatically the instant it's no longer forced —
  // no separate "un-collapse" step needed anywhere else.
  useEffect(() => {
    if (!active) return
    applyPeek(forceZero ? 0 : tiersRef.current[tier])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forceZero, active])

  const animateTo = useCallback((targetPeek, targetTier) => {
    cancelAnimationFrame(rafRef.current)
    const from = peekRef.current
    const delta = targetPeek - from
    if (Math.abs(delta) < 0.5 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      applyPeek(targetPeek)
      setTier(targetTier)
      return
    }
    const start = performance.now()
    const tick = (now) => {
      const t = Math.min(1, (now - start) / SNAP_ANIM_MS)
      applyPeek(from + delta * EASE_OUT_CUBIC(t))
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick)
      } else {
        setTier(targetTier)
      }
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [applyPeek])

  const snapToTier = useCallback((t) => {
    animateTo(tiersRef.current[t], t)
  }, [animateTo])

  // Keep the sheet pinned at its committed tier when the viewport resizes
  // (e.g. mobile keyboard, orientation change) or the tier changes
  // programmatically (grip tap).
  useEffect(() => {
    applyPeek(snapPeeks[tier])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapPeeks.collapsed, snapPeeks.half, snapPeeks.full, tier])

  const nearestTier = useCallback((peek, velocity) => {
    const peeks = tiersRef.current
    const order = ['collapsed', 'half', 'full']
    // A fast flick commits to the next tier in the flick direction even if
    // the drag hasn't crossed the midpoint yet — feels far more natural
    // than pure nearest-distance snapping.
    if (Math.abs(velocity) > VELOCITY_FLING_PX_MS) {
      const dir = velocity < 0 ? 1 : -1 // moving up (negative dy) → expand
      const idx = order.reduce((best, t, i) =>
        Math.abs(peeks[t] - peek) < Math.abs(peeks[order[best]] - peek) ? i : best, 0)
      return order[Math.min(order.length - 1, Math.max(0, idx + dir))]
    }
    return order.reduce((best, t) =>
      Math.abs(peeks[t] - peek) < Math.abs(peeks[best] - peek) ? t : best, order[0])
  }, [])

  // Removes whatever move/up listeners the most recent drag registered.
  // Reads them from a ref instead of referencing a handler by name, so
  // there's no circular "function removes its own listener" closure.
  const stopDragListening = useCallback(() => {
    const l = listenersRef.current
    if (!l) return
    window.removeEventListener('pointermove', l.move)
    window.removeEventListener('pointerup', l.up)
    window.removeEventListener('pointercancel', l.up)
    listenersRef.current = null
  }, [])

  // Bug fix — state-lifecycle root cause, companion to the browseSheet
  // reset in Home.jsx: an in-flight `animateTo` snap (its rAF loop) or an
  // in-progress drag previously kept running past the exact moment this
  // sheet instance stopped being the active/visible one — the belt-and-
  // braces cleanup further up this file only tears those down when the
  // WHOLE HOOK unmounts, which never happens here (Home.jsx calls
  // useDraggableSheet unconditionally for all three sheets; only their
  // DOM is conditionally rendered). So a snap animation started right
  // before the user exits navigation (or backs out of a preview) could
  // still be mid-flight when this sheet deactivates, and its next tick(s)
  // would go on writing peekRef/`--sheet-h` for a sheet nothing on screen
  // corresponds to anymore, however briefly, until activeRef itself
  // caught up. Tying the same teardown to `active` going false — not just
  // to unmount — means a sheet always stops moving the instant it's no
  // longer the one on screen, never a frame later.
  useEffect(() => {
    if (!active) {
      cancelAnimationFrame(rafRef.current)
      stopDragListening()
    }
  }, [active, stopDragListening])

  const onPointerDown = useCallback((e) => {
    // Only the primary mouse button / a real touch/pen point starts a drag.
    if (e.button != null && e.button !== 0) return
    cancelAnimationFrame(rafRef.current)
    stopDragListening() // clear any prior drag's listeners first (e.g. multi-touch) — never stack duplicates

    // Priority 7 (Phase 4.2.7) root-cause fix for "sheet occasionally gets
    // stuck when fully expanded": without pointer capture, a fast drag
    // near a screen edge could have its pointer events hijacked mid-gesture
    // by the browser's own competing gesture recognizer (iOS edge-swipe,
    // overscroll/refresh, etc). When that happened, neither `pointerup`
    // nor `pointercancel` ever fired on `window`, so `up()` never ran —
    // the sheet was left wherever the last raw drag frame had put it,
    // never snapped to a tier, and no longer responded to the next drag
    // (a stale, never-cleared dragRef). Capturing the pointer on the grip
    // itself guarantees this element keeps receiving move/up events for
    // that pointer for its entire lifetime, regardless of where it
    // physically travels or what other gesture the OS tries to start.
    const pointerId = e.pointerId
    try { e.currentTarget.setPointerCapture?.(pointerId) } catch { /* already released — ignore */ }

    dragRef.current = {
      startY: e.clientY, startPeek: peekRef.current,
      lastY: e.clientY, lastT: performance.now(), v: 0, active: false,
    }
    setDragging(true)

    const move = (ev) => {
      const d = dragRef.current
      if (!d) return
      const y = ev.clientY
      const now = performance.now()
      if (now > d.lastT) d.v = (y - d.lastY) / (now - d.lastT)
      d.lastY = y; d.lastT = now
      const dy = d.startY - y   // dragging up = positive = more peek
      if (!d.active && Math.abs(dy) > DRAG_ACTIVATE_PX) d.active = true
      if (!d.active) return
      // Once a real drag is underway, stop the browser from also treating
      // it as a page scroll/refresh gesture — belt-and-braces alongside
      // pointer capture above.
      ev.preventDefault?.()
      const peeks = tiersRef.current
      const lo = Math.min(peeks.collapsed, peeks.half, peeks.full)
      const hi = Math.max(peeks.collapsed, peeks.half, peeks.full)
      // Small rubber-band past the ends instead of a hard stop.
      let next = d.startPeek + dy
      if (next < lo) next = lo - (lo - next) * 0.35
      if (next > hi) next = capTop ? hi : hi + (next - hi) * 0.35
      applyPeek(next)
    }

    const up = () => {
      const d = dragRef.current
      dragRef.current = null
      setDragging(false)
      stopDragListening()
      try { e.currentTarget.releasePointerCapture?.(pointerId) } catch { /* already released — ignore */ }
      if (!d || !d.active) return // was a tap, not a drag — click handler on the grip handles it
      const target = nearestTier(peekRef.current, d.v || 0)
      snapToTier(target)
    }

    listenersRef.current = { move, up }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }, [applyPeek, capTop, nearestTier, snapToTier, stopDragListening])

  const cycleTier = useCallback(() => {
    const order = ['collapsed', 'half', 'full']
    const next = order[(order.indexOf(tier) + 1) % order.length]
    snapToTier(next)
  }, [tier, snapToTier])

  useEffect(() => () => {
    cancelAnimationFrame(rafRef.current)
    stopDragListening()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // How much of the box sits below the screen at the settled tier. Scrollable
  // content needs this much extra room at its end to be fully reachable.
  const hiddenHeight = Math.max(0, Math.round(maxH - snapPeeks[tier]))

  return { sheetRef, tier, dragging, hiddenHeight, snapToTier, cycleTier, onPointerDown }
}
