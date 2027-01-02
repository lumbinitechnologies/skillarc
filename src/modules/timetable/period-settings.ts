import { z } from "zod"
import { periodTimings } from "@/modules/mobile/student/academic-time"

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/)
const minutes = (time:string)=>Number(time.slice(0,2))*60+Number(time.slice(3,5))
const format = (time:number)=>[Math.floor(time/60), time%60].map(n=>String(n).padStart(2,"0")).join(":")

export const periodSettings = z.object({
  start_time:clock,
  end_time:clock,
  period_duration_minutes:z.number().int().positive().max(1439),
  number_of_periods:z.number().int().positive().max(1439),
  period_timings:z.array(z.object({
    id:z.string(),label:z.string().trim().min(1).max(80),time:z.string().trim().max(40),
  }).strict()).min(1).max(1439),
}).strict().refine(value=>{
  const rows=value.period_timings
  if (rows.length!==value.number_of_periods) return false
  const parsed=periodTimings(rows)
  let available=minutes(value.start_time)
  for (const [index,period] of rows.entries()) {
    const slot=parsed.get(index+1)
    if (period.id!=="P"+(index+1) || !slot || slot.start<available || slot.end>minutes(value.end_time))
      return false
    available=slot.end
  }
  return true
})

export function generatePeriods(start:string,end:string,count:number,duration:number) {
  if (!clock.safeParse(start).success || !clock.safeParse(end).success ||
      !Number.isInteger(count) || count<=0 || !Number.isInteger(duration) || duration<=0 ||
      minutes(start)+count*duration>minutes(end)) return null
  return Array.from({length:count},(_,index)=>{
    const from = minutes(start)+index*duration
    return {id:"P"+(index+1),label:"Period "+(index+1),time:format(from)+" – "+format(from+duration)}
  })
}
