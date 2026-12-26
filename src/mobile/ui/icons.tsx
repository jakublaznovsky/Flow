import type { ReactNode } from 'react'

const icon = (paths: ReactNode, size = 22) => (
  <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">{paths}</svg>
)

export const TodayIcon = () => icon(<><circle cx="8" cy="8" r="5.75" /><path d="M5.6 8.2l1.7 1.7 3.2-3.5" /></>)
export const BoardIcon = () => icon(<><rect x="1.75" y="2.25" width="3.5" height="11.5" rx="1" /><rect x="6.25" y="2.25" width="3.5" height="8" rx="1" /><rect x="10.75" y="2.25" width="3.5" height="5.5" rx="1" /></>)
export const PlusIcon = () => icon(<path d="M8 3v10M3 8h10" />)
export const CalendarIcon = () => icon(<><rect x="2" y="3" width="12" height="11" rx="1.5" /><path d="M2 6.5h12M5.25 1.75v2.5M10.75 1.75v2.5" /></>)
export const ParkingIcon = () => icon(<><path d="M2 9.25l2-6h8l2 6v3.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" /><path d="M2 9.25h3.5a2.5 2.5 0 0 0 5 0H14" /></>)
export const GearIcon = () => icon(<><circle cx="8" cy="8" r="2.25" /><path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.06 1.06M11.34 11.34l1.06 1.06M3.6 12.4l1.06-1.06M11.34 4.66l1.06-1.06" /></>)
export const BackIcon = () => icon(<path d="M10 3L5 8l5 5" />)
export const NextIcon = () => icon(<path d="M6 3l5 5-5 5" />)
export const CloseIcon = () => icon(<path d="M4 4l8 8M12 4l-8 8" />, 18)
export const MoreIcon = () => icon(<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.2" />)
export const ChevronIcon = () => icon(<path d="M6 3.5L10.5 8 6 12.5" />, 16)
export const CheckIcon = () => icon(<path d="M3.5 8.5l3 3 6-6.5" />, 18)
export const ClockIcon = () => icon(<><circle cx="8" cy="8" r="5.75" /><path d="M8 4.75V8l2.25 1.5" /></>, 16)
