import { CATEGORY_META, categoryKey, displayLocationName } from '../constants'
import Icon from './Icon'

export default function LocationCard({ location, onSelect, onDirections, isDestination }) {
  const key = categoryKey(location.category)
  const meta = CATEGORY_META[key] || {}
  return (
    <div
      className="location-card"
      onClick={() => onSelect(location)}
      style={{ background: isDestination ? 'var(--surface)' : undefined }}
    >
      <span className="category-tile" style={{ '--cat': meta.color }}><Icon name={key} /></span>
      <div className="location-info">
        <div className="location-name">{displayLocationName(location)}</div>
        <div className="location-sub">{location.department || meta.label}</div>
      </div>
      <button
        className="go-button"
        onClick={e => { e.stopPropagation(); onDirections(location) }}
      >
        <Icon name="route" size={16} />
        Directions
      </button>
    </div>
  )
}
