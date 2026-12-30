import assert from "node:assert/strict"
import { test } from "node:test"
import { generatePeriods, periodSettings } from "./period-settings"

test("preserve zero hours and minutes, allow adjacent classes, reject overlap and missing periods",()=>{
  const timings = generatePeriods("09:00","11:00",2,60)
  assert.deepEqual(timings,[
    {id:"P1",label:"Period 1",time:"09:00 – 10:00"},
    {id:"P2",label:"Period 2",time:"10:00 – 11:00"},
  ])
  assert.equal(generatePeriods("00:00","01:00",1,60)?.[0].time,"00:00 – 01:00")
  for (const count of [0,1.5,3,Infinity]) assert.equal(generatePeriods("09:00","11:00",count,60),null)
  const valid={ start_time:"09:00:00",end_time:"11:00:00",number_of_periods:2,
    period_duration_minutes:60,period_timings:timings }
  assert.equal(periodSettings.safeParse(valid).success,true)
  for (const time of ["09:59 – 11:00","10:01 – 11:01","10:55 – 10:55","10:00 – 1:00","10:00 – 10:99"]) {
    assert.equal(periodSettings.safeParse({...valid,period_timings:[timings[0],{...timings[1],time}]}).success,false)
  }
  assert.equal(periodSettings.safeParse({...valid,period_timings:timings.slice(0,1)}).success,false)
})
