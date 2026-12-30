import { test } from "node:test"
import assert from "node:assert/strict"
import { calculateSimilarityScore as compare } from "./course-overlap"

test("exact text, different scripts and empty inputs have defined behavior",()=>{
  assert.equal(compare(" \n","  "),0)
  assert.equal(compare("Answer","\nAnswer  "),100)
  assert.equal(compare("aaaa","zzzz"),0)
  assert.equal(compare("ಭೂಮಿ","ಭೂಮಿ"),100)
  assert.ok(compare("ಭೂಮಿ","ವಿಜ್ಞಾನ") < 80)
})

test("comparison is bounded, symmetric and distinguishes differing long work",()=>{
  const ridge="Observations from the ridge above the river. "
  const other="Water samples were taken from the lake. "
  for(const [a,b] of [[ridge,other],[ridge,ridge+other],[other,ridge.repeat(3)],[ridge.repeat(80),ridge.repeat(80)+other]]){
    const rate=compare(a,b)
    assert.ok(Number.isInteger(rate) && rate>=0 && rate<100)
    assert.equal(rate,compare(b,a))
  }
  assert.ok(compare(ridge,ridge+other)>compare(ridge,other))
})
