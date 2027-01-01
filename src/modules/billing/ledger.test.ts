import assert from "node:assert/strict"
import { test } from "node:test"
import { money, paise, schedule, summary, type Plan } from "./ledger"

test("INR amounts must already be valid in whole paise", () => {
  for (const invalid of ["", "0", "-2", "0.001", "1e2", "1.1.1", "1,000", "10000000000", "NaN"]) {
    assert.equal(paise(invalid), null)
  }
  assert.equal(paise("0.01"), 1)
  assert.equal(paise(" 900.1 "), 90010)
  assert.equal(paise("9999999999.99"), 999999999999)
  assert.equal(money(123456.7, "INR"), "₹1,23,456.70")
  assert.equal(money(975, "INR"), "₹975")
  assert.equal(money(null, "INR"), "—")
})

test("all schedule previews reconcile and keep the original calendar anchor", () => {
  for (const count of [1, 2, 3, 4, 6]) {
    for (const amount of ["100", "500.01", "625.93", "9999999999.99"]) {
      const result = schedule(amount, count, "2099-12-31", "2099-12-31")
      assert.equal(result.length, count)
      assert.equal(result.reduce((n, i) => n + Math.round(i.amount * 100), 0), paise(amount))
    }
  }
  const preview = (date: string) => schedule("1000.01", 4, date, "2001-01-01")
  assert.deepEqual(preview("2023-12-31").map(i => i.due), ["2023-12-31", "2024-02-29", "2024-04-30", "2024-06-30"])
  assert.deepEqual(preview("2099-12-31").map(i => i.due), ["2099-12-31", "2100-02-28", "2100-04-30", "2100-06-30"])
  assert.deepEqual(preview("2027-01-31").map(i => i.due), ["2027-01-31", "2027-03-31", "2027-05-31", "2027-07-31"])
  for (const date of ["2100-02-29", "2000-09-10", "2099-13-14", "9999-12-31", ""]) {
    assert.deepEqual(preview(date), [])
  }
  assert.deepEqual(schedule("99.99", 1, "2027-07-07", "2027-07-06"), [])
  assert.deepEqual(schedule("101", 5, "2027-07-07", "2027-07-06"), [])
})

test("include all plans and withhold aggregate balances if one needs reconciliation", () => {
  const record: Plan = {
    id: "A", campus: "Fixture", studentId: "S", studentName: "Learner",
    currency: "INR", total: 101.05, paid: 0.1, balance: 100.95, reconciled: true,
    registration: null, program: null, installments: [],
  }
  const other = { ...record, id: "B", paid: 0.2, balance: 100.85 }
  const complete = summary([record, other])
  assert.equal(complete.paid, 0.3)
  assert.equal(complete.balance, 201.8)
  assert.equal(summary([{ ...record, paid: 101.04, balance: 0.01 }]).percent, 99)
  const pending = summary([record, { ...other, reconciled: false }])
  assert.equal(pending.balance, null)
  assert.equal(pending.paid, null)
  assert.equal(pending.percent, null)
})

test("currency labels preserve accepted amounts and never combine unlike or unknown currency", () => {
  assert.equal(money(123456.78, "AUD"), "AUD 123,456.78")
  assert.equal(money(100, undefined), "100 (currency unknown)")
  assert.equal(money(123456.78, null), "123,456.78 (currency unknown)")
  assert.equal(money(123.45, "USD"), "USD 123.45")
  const plan: Plan = {
    id: "A", campus: "Fixture", studentId: "S", studentName: "Learner", currency: "INR",
    total: 101.05, paid: 0.1, balance: 100.95, reconciled: true,
    registration: null, program: null, installments: [],
  }
  for (const currency of ["AUD", null]) {
    const result = summary([plan, { ...plan, id: "B", currency }])
    assert.equal(result.total, null)
    assert.equal(result.paid, null)
    assert.equal(result.balance, null)
    assert.equal(result.percent, null)
  }
  assert.equal(summary([{ ...plan, currency: null }]).total, null)
  assert.equal(summary([{ ...plan, currency: "AUD" }]).total, 101.05)
})
