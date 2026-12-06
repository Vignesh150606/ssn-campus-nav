import { Navigate } from 'react-router-dom'
import { useScheduleOff } from '../hooks/useScheduleOff'

// With the schedule switched off, old event links and printed QR codes open the map.
export default function ScheduleOnly({ children }) {
  const off = useScheduleOff()
  if (off === null) return null // wait for the saved data, so a switched-off schedule is never missed
  return off ? <Navigate to="/" replace /> : children
}
