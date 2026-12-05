import { useEffect, useState } from 'react'
import { getSavedCampusContent, isScheduleOff, subscribe } from '../data/dataClient'

// Reads the published switch from the saved snapshot. It never makes a request of its own.
export function useScheduleOff() {
  const [off, setOff] = useState(isScheduleOff)
  useEffect(() => {
    let alive = true
    const read = () => { if (alive) setOff(isScheduleOff()) }
    const stop = subscribe('schedule', read)
    getSavedCampusContent().then(read, () => {})
    return () => { alive = false; stop() }
  }, [])
  return off
}
