// A campus can have separate week records for each section. Compare the
// actual class dates, even if two sections start their weeks on different days.
interface Week { id:string; section_id:string; start_date:string; end_date:string }
interface Booking { section_id:string|null; day:string|null; week_id:string|null }

function classDate(week:Week,day:string|null) {
  const weekday = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].indexOf(day ?? "")
  if (weekday<0) return null
  const date = new Date(week.start_date+"T00:00:00Z")
  date.setUTCDate(date.getUTCDate() + (weekday-date.getUTCDay()+7)%7)
  const value = date.toISOString().slice(0,10)
  return value<=week.end_date ? value : null
}

export function activeScheduleRows<T extends Booking>(slots:T[],weeks:Week[],active:string|null) {
  const dated = new Set(weeks.map(week=>week.section_id))
  const index = new Map(weeks.map(week=>[week.id,week]))
  const selected = active ? index.get(active) : null
  if (active && !selected) throw new Error("Week no longer available.")
  return slots.filter(slot=>{
    if (!slot.section_id) return false
    if (!slot.week_id) return !dated.has(slot.section_id) && (!selected || Boolean(classDate(selected,slot.day)))
    const week = index.get(slot.week_id)
    if (!week || !selected || week.section_id!==slot.section_id) return false
    const date = classDate(week,slot.day)
    return Boolean(date && date===classDate(selected,slot.day))
  })
}
