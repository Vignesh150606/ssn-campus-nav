import { useEffect, useRef, useState } from 'react'

const STORAGE_KEY = 'ssn_install_prompt_v1'
const COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000

function savedChoice() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
  } catch {
    return null
  }
}

function remember(status) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ status, at: Date.now() }))
  } catch { /* The current page still remembers a dismissal in memory. */ }
}

function isInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    navigator.standalone === true || savedChoice()?.status === 'installed'
}

function getDevice() {
  const ua = navigator.userAgent
  return {
    ios: /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1),
    android: /Android/i.test(ua),
    inApp: /Instagram|FBAN|FBAV|Line\/|MicroMessenger|;\s*wv\)/i.test(ua),
  }
}

export default function InstallPrompt({ children }) {
  const [installed, setInstalled] = useState(isInstalled)
  const [dismissed, setDismissed] = useState(() => {
    const choice = savedChoice()
    return choice?.status === 'dismissed' && Date.now() - choice.at < COOLDOWN_MS
  })
  const [nativePrompt, setNativePrompt] = useState(null)
  const [installing, setInstalling] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [copyStatus, setCopyStatus] = useState('')
  const [device] = useState(getDevice)
  const dialog = useRef(null)

  useEffect(() => {
    if (installed) return
    function capture(event) {
      event.preventDefault()
      setNativePrompt(event)
    }
    function complete() {
      remember('installed')
      setNativePrompt(null)
      setInstalled(true)
    }
    window.addEventListener('beforeinstallprompt', capture)
    window.addEventListener('appinstalled', complete)
    return () => {
      window.removeEventListener('beforeinstallprompt', capture)
      window.removeEventListener('appinstalled', complete)
    }
  }, [installed])

  useEffect(() => {
    const node = dialog.current
    if (!showHelp || !node || node.open) return
    if (typeof node.showModal === 'function') node.showModal()
    else node.setAttribute('open', '')
  }, [showHelp])

  function dismiss() {
    remember('dismissed')
    setDismissed(true)
  }

  async function showInstall() {
    if (installed || installing) return
    if (!nativePrompt) {
      setCopyStatus('')
      setShowHelp(true)
      return
    }
    setInstalling(true)
    try {
      await nativePrompt.prompt()
      const { outcome } = await nativePrompt.userChoice
      if (outcome === 'accepted') {
        remember('installed')
        setInstalled(true)
      } else dismiss()
    } catch {
      setCopyStatus('')
      setShowHelp(true)
    } finally {
      setNativePrompt(null)
      setInstalling(false)
    }
  }

  function closeHelp() {
    const node = dialog.current
    if (node?.open && typeof node.close === 'function') node.close()
    setShowHelp(false)
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setCopyStatus('Link copied.')
    } catch {
      setCopyStatus('Copy this page’s address from your browser menu.')
    }
  }

  return (
    <>
      {children({ canInstall: !installed, showInstall })}
      {!installed && !dismissed && (nativePrompt || installing) && (
        <aside className="install-banner" aria-label="Install Campus Navigator">
          <img src="/icons/icon-192.png" alt="" />
          <div className="install-banner-copy"><strong>Install Campus Navigator</strong><span>Find it on your home screen.</span></div>
          <button className="install-primary" type="button" disabled={installing} onClick={showInstall}>
            {installing ? 'Installing…' : 'Install'}
          </button>
          <button className="install-dismiss" type="button" onClick={dismiss} aria-label="Dismiss install invitation">×</button>
        </aside>
      )}
      {showHelp && (
        <dialog ref={dialog} className="install-help" aria-labelledby="install-help-title" onClose={() => setShowHelp(false)}>
          <div className="install-help-heading">
            <h2 id="install-help-title">Install Campus Navigator</h2>
            <button className="install-dismiss" type="button" aria-label="Close install instructions" onClick={closeHelp}>×</button>
          </div>
          {device.inApp ? (
            <>
              <p>Use this app’s menu to open the page in Safari or Chrome. You can also copy the link and open it there.</p>
              <button className="install-primary" type="button" onClick={copyLink}>Copy link</button>
              <p role="status">{copyStatus}</p>
            </>
          ) : device.ios ? (
            <ol><li>Open your browser’s Share menu.</li><li>Tap <strong>Add to Home Screen</strong>.</li><li>Tap <strong>Add</strong> to finish.</li></ol>
          ) : (
            <p>Open your browser’s menu and look for <strong>Install app</strong> or <strong>Add to Home screen</strong>. If your browser offers neither, you can continue using the map here.</p>
          )}
          <button className="install-primary" type="button" onClick={closeHelp}>Keep browsing</button>
        </dialog>
      )}
    </>
  )
}
