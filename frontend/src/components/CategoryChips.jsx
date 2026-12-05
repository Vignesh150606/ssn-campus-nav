import { CATEGORY_META } from '../constants'
import Icon from './Icon'

export default function CategoryChips({ active, onChange }) {
  return (
    <div className="chip-row">
      <button className={`chip ${!active ? 'active' : ''}`} style={{ '--cat': 'var(--ssn-navy)' }} onClick={() => onChange(null)}>
        <span className="chip-icon"><Icon name="all" size={15} /></span>
        All
      </button>
      {Object.entries(CATEGORY_META).map(([key, meta]) => (
        <button
          key={key}
          className={`chip ${active === key ? 'active' : ''}`}
          style={{ '--cat': meta.color }}
          onClick={() => onChange(active === key ? null : key)}
        >
          <span className="chip-icon"><Icon name={key} size={15} /></span>
          {meta.label}
        </button>
      ))}
    </div>
  )
}
