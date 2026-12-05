// One line-icon set for the visitor screens, drawn inline so nothing is fetched.
const PATHS = {
  all: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  academic: 'M2 9l10-5 10 5-10 5zM6 11.5V16c3.5 2.7 8.500 2.700 12 0v-4.500M22 9v6',
  hostel: 'M3 18V6M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5M7 11.500a1.500 1.500 0 1 0 0-.01',
  dining: 'M7 3v18M4 3v5a3 3 0 0 0 6 0V3M17 21V3c-2.500 1.500-3.500 4.500-3.500 8H17',
  gate: 'M4 21V10a8 8 0 0 1 16 0v11M9 21V11M15 21V11M2 21h20',
  library: 'M12 6C9.500 4 6 4 3 5v14c3-1 6.500-1 9 1 2.500-2 6-2 9-1V5c-3-1-6.500-1-9 1zM12 6v14',
  auditorium: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3M8 21h8',
  sports: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3.500 9.500c5 .5 8.500 4 9 11M20.500 14.500c-5-.5-8.500-4-9-11',
  admin: 'M3 21h18M5 21V9l7-5 7 5v12M9 21v-6h6v6',
  medical: 'M9 4h6v5h5v6h-5v5H9v-5H4V9h5z',
  parking: 'M7 21V3h6a5.500 5.500 0 0 1 0 11H7',
  landmark: 'M6 21V3M6 4h12l-2.500 4L18 12H6',
  locate: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3',
  pin: 'M12 21s-7-6-7-11.500a7 7 0 0 1 14 0C19 15 12 21 12 21zM12 7a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z',
  route: 'M5 21v-6a4 4 0 0 1 4-4h10M15 6l5 5-5 5',
  restroom: 'M8 3.500a1.500 1.500 0 1 0 0 .01M16 3.500a1.500 1.500 0 1 0 0 .01M6 21v-6H5v-6h6v6h-1v6M16 8l-3 8h2v5h2v-5h2z',
  water: 'M12 3s6 6.500 6 11a6 6 0 0 1-12 0c0-4.500 6-11 6-11z',
  warning: 'M12 4L2.500 20h19zM12 10v4M12 17v.01',
  close: 'M6 6l12 12M18 6L6 18',
  share: 'M12 15V3M8 7l4-4 4 4M5 12v8h14v-8',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  repeat: 'M4 12a8 8 0 0 1 14-5l2 2M20 4v5h-5M20 12a8 8 0 0 1-14 5l-2-2M4 20v-5h5',
  sound: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.500 6.500a8 8 0 0 1 0 11',
  mute: 'M4 9v6h4l5 4V5L8 9zM17 9.500l5 5M22 9.500l-5 5',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
  check: 'M4 12l5 5L20 6',
  straight: 'M12 21V4M6 10l6-6 6 6',
  left: 'M18 21v-7a4 4 0 0 0-4-4H5M10 5l-5 5 5 5',
  right: 'M6 21v-7a4 4 0 0 1 4-4h9M14 5l5 5-5 5',
  'slight left': 'M15 21v-8L7 5M7 12V5h7',
  'slight right': 'M9 21v-8l8-8M10 5h7v7',
  'u-turn': 'M17 21V9a5 5 0 0 0-10 0v8M3 13l4 4 4-4',
}

export default function Icon({ name, size = 20, strokeWidth = 1.9 }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name] || PATHS.pin} />
    </svg>
  )
}
