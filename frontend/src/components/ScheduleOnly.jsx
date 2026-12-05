import { Navigate } from 'react-router-dom'
import { useScheduleOff } from '../hooks/useScheduleOff'

// With the schedule switched off, old event links and printed QR codes open the map.
export default function ScheduleOnly({ children }) {
  return useScheduleOff() ? <Navigate to="/" replace /> : children
}
