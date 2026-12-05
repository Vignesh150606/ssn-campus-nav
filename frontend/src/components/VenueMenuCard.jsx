import { useEffect, useId, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { foodMenus } from '../data/foodMenus.js'
import { formatEventDate } from '../utils/eventDateTime.js'
import Icon from './Icon'

export default function VenueMenuCard({ venueId, compact = false, showEmpty = false }) {
  const photo = foodMenus[venueId]
  const [failedFile, setFailedFile] = useState(null)
  const location = useLocation()
  const navigate = useNavigate()
  const menuId = useId()
  const dialog = useRef(null)
  const open = Boolean(photo && failedFile !== photo.file && location.state?.menuDialog === menuId)

  useEffect(() => {
    if (open) dialog.current?.showModal()
  }, [open])

  if (!photo || failedFile === photo.file) return showEmpty
    ? <p className="venue-menu-empty">{photo ? 'Menu photo unavailable.' : 'No menu photo has been added.'}</p>
    : null

  const label = 'Menu (photo from ' + formatEventDate(photo.date) + ')'
  function show() {
    navigate(location.pathname + location.search + location.hash, {
      state: { ...location.state, menuDialog: menuId },
    })
  }

  return (
    <div className={compact ? 'static-menu compact' : 'static-menu'}>
      <button className="static-menu-trigger" type="button" onClick={show} aria-label={label + ', enlarge'}>
        <img src={photo.file} alt={photo.alt} onError={() => setFailedFile(photo.file)} />
        <span>{label}</span>
      </button>
      {open && (
        <dialog ref={dialog} className="static-menu-dialog" aria-label={label}
          onCancel={event => { event.preventDefault(); navigate(-1) }}
          onClick={event => { if (event.target === event.currentTarget) navigate(-1) }}>
          <button type="button" className="venue-menu-lightbox-close" aria-label="Close menu" onClick={() => navigate(-1)}><Icon name="close" /></button>
          <img src={photo.file} alt={photo.alt} onError={() => { setFailedFile(photo.file); navigate(-1) }} />
        </dialog>
      )}
    </div>
  )
}
