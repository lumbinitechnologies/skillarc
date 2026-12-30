import {strict as assert} from "node:assert"
import {test} from "node:test"
import {assessment,indexResults,type ResultKey,type ResultEvent} from "./results"
import {publishedProgress} from "@/lib/gradebook"

const key:ResultKey={kind:"submission",target_id:"work",student_id:"learner"}
const event=(sequence:number,action:ResultEvent["action"],score:number):ResultEvent=>({
  ...key,sequence,action,score,subject_id:"course",actor_id:"teacher",maximum:100,work_revision:1,
  recorded_at:"2026-12-31T00:00:00Z",automatic:false,feedback:null,
})

test("publication stays visible across a private grade edit, but a new response requires new grading",()=>{
  const history=[event(1,"draft",45),event(2,"publish",45),event(3,"draft",66)]
  const source=indexResults(history)
  const current=assessment(source,key,1)
  assert.equal(current.published?.score,45)
  assert.equal(current.draft?.score,66)
  assert.equal(current.canPublish,true)
  assert.deepEqual(current.change("publish"),{...key,action:"publish",expected:3,work_revision:1})
  const next=assessment(source,key,2)
  assert.equal(next.published?.score,45)
  assert.equal(next.canPublish,false)
  assert.equal(next.draft,undefined)
  assert.deepEqual(next.change("draft"),{...key,action:"draft",expected:3,work_revision:2})
  assert.equal(assessment(source,{...key,student_id:"peer"},1).events.length,0)
  const revoked=assessment(indexResults([...history,event(4,"unpublish",66)]),key,1)
  assert.equal(revoked.published,undefined)
  assert.equal(revoked.draft?.score,66)
  assert.equal(revoked.canPublish,true)
})

test("missing marks do not supply a denominator or zero. Published zero, fractional and unweighted marks count",()=>{
  const missing=[null,undefined,"",NaN,"  "].map(score=>({score,max_score:10,weight:25}))
  assert.deepEqual(publishedProgress(missing),{points:null,possible:0,percentage:null,preview:null})
  const zero={score:0,max_score:30,weight:50}
  assert.deepEqual(publishedProgress([...missing,zero]),{points:0,possible:30,percentage:0,preview:0})
  const half={score:"12.5",max_score:25,weight:40}
  const extra={score:5,max_score:5,weight:0}
  assert.deepEqual(publishedProgress([...missing,zero,half,extra]),{points:17.5,possible:60,percentage:29,preview:20})
})
