import { useState, type ReactNode } from 'react'
import { boardColumns, type Card } from '../../model/board'
import { looseDoneOn, reopenLooseDone } from '../../model/inbox'
import { DayNote } from './DayNote'
import { ChevronIcon, GearIcon } from './icons'
import { Check, MobileCard } from './MobileCard'
import { useMobile } from './mobileContext'
import { Screen } from './Screen'

/** A section that opens and closes; closed at first. */
function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section>
      <h2 className="m-disclosure">
        <button type="button" className="m-hit" aria-expanded={open} onClick={() => setOpen(!open)}><ChevronIcon />{title}</button>
      </h2>
      {open && children}
    </section>
  )
}

const cardItems = (cards: Card[]) => cards.map((c) => <MobileCard key={c.key} card={c} />)

/** Today's cards, tomorrow's, what is done today, and today's note. All projects, whatever the Board's filter. */
export function TodayTab() {
  const { flow, openScreen } = useMobile()
  const { data, today, order, apply } = flow
  const cols = boardColumns(data, today, null, order)
  const loose = looseDoneOn(data, today)
  const done = cols.done.length + loose.length
  return (
    <Screen title="Today" action={<button type="button" className="m-hit m-icon" aria-label="Settings" onClick={() => openScreen('settings')}><GearIcon /></button>}>
      {cols.today.length > 0 ? <ul role="list" className="m-cards">{cardItems(cols.today)}</ul> : <p className="m-empty">pick up to 3</p>}
      <Disclosure title="Tomorrow">
        {cols.tomorrow.length > 0 ? <ul role="list" className="m-cards">{cardItems(cols.tomorrow)}</ul> : <p className="m-empty">Plan tomorrow here</p>}
      </Disclosure>
      <Disclosure title={`Done today (${done})`}>
        {done > 0 ? (
          <ul role="list" className="m-cards">
            {cardItems(cols.done)}
            {loose.map(({ ref, nth, title }) => (
              <li key={`${ref}-${nth}`} className="m-card is-done">
                <Check label={`Done: ${title}`} checked onChange={() => apply((d) => reopenLooseDone(d, ref, today, nth))} />
                <div className="m-card-head"><span className="m-card-title">{title}</span></div>
                <div className="m-card-body"><div className="m-card-meta"><span className="m-no-project">No project</span></div></div>
              </li>
            ))}
          </ul>
        ) : <p className="m-empty">Tick a card when it's done</p>}
      </Disclosure>
      <DayNote key={today} date={today} />
    </Screen>
  )
}
