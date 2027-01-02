import test from "node:test"
import assert from "node:assert/strict"
import { activeScheduleRows } from "./active-schedule-rows"

const weeks = [
  {id:"a",section_id:"A",start_date:"2027-01-04",end_date:"2027-01-09"},
  {id:"b",section_id:"B",start_date:"2027-01-03",end_date:"2027-01-08"},
  {id:"c",section_id:"B",start_date:"2027-01-10",end_date:"2027-01-15"},
]
const slots = [
  {section_id:"A",week_id:null,day:"Monday"},
  {section_id:"A",week_id:"a",day:"Monday"},
  {section_id:"B",week_id:"b",day:"Monday"},
  {section_id:"B",week_id:"c",day:"Monday"},
  {section_id:"B",week_id:"b",day:"Sunday"},
  {section_id:"C",week_id:null,day:"Wednesday"},
  {section_id:"C",week_id:"a",day:"Monday"},
]

test("clash inspector includes the same date across sections and excludes dormant classes",()=>{
  assert.deepEqual(activeScheduleRows(slots,weeks,"a"),[slots[1],slots[2],slots[5]])
  assert.deepEqual(activeScheduleRows(slots,weeks,null),[slots[5]])
  assert.deepEqual(activeScheduleRows(slots,[],null),[slots[0],slots[5]])
  assert.throws(()=>activeScheduleRows(slots,weeks,"removed"))
})
