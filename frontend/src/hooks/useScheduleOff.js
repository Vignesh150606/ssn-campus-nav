import { useEffect, useState } from 'react'
import { getSavedCampusContent, isScheduleOff, subscribe } from '../data/dataClient'

// Reads the published switch from the saved snapshot. It never makes a request of its own.
// Returns null until the saved data has been read, then true or false.
export function useScheduleOff() {
  const [off, setOff] = useState(() => (isScheduleOff() ? true : null))
  useEffect(() => {
    let alive = true
    const read = () => { if (alive) setOff(isScheduleOff()) }
    const stop = subscribe('schedule', read)
    getSavedCampusContent().then(read, read)
    return () => { alive = false; stop() }
  }, [])
  return off
}
