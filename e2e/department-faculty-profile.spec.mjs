import { test, expect } from './roles.mjs'
import { fixtures, rows } from './local.mjs'

test('institution-admin-department-staff-review first department staff edit preserves employee ID and stale input', async ({ page, login }) => {
  const db = fixtures()
  const email = 'faculty@skillarc-fixtures.invalid'
  const member = await rows(db.from('users').select('id,name,department_id,institution_id,membership_revision').eq('email', email).single())
  const previous = await rows(db.from('staff').select('id,institution_id,employee_id').eq('id', member.id).maybeSingle())
  const employeeId = 'E2E-DEPT-PROFILE'
  await rows(db.from('staff').upsert({ id: member.id, institution_id: member.institution_id, employee_id: employeeId }))
  const path = `/api/faculty/${member.id}`
  let signedIn = false
  try {
    await login('admin', `/dashboard/institution-admin/departments/${member.department_id}`)
    signedIn = true
    await page.getByRole('button', { name: /^Faculty\b/ }).click()
    const row = page.locator('div.group').filter({ hasText: email })
    await row.locator('[title="Edit"]:visible').click()
    let dialog = page.getByRole('dialog')
    await expect(dialog.getByLabel('Employee ID')).toHaveValue(employeeId)
    await dialog.getByLabel('Full Name').fill('Department first edit')
    await dialog.getByRole('button', { name: 'Save Changes' }).click()
    await expect(dialog).toHaveCount(0)
    expect((await rows(db.from('staff').select('employee_id').eq('id', member.id).single())).employee_id).toBe(employeeId)
    await row.locator('[title="Edit"]:visible').click()
    dialog = page.getByRole('dialog')
    await dialog.getByLabel('Full Name').fill('Unsaved department edit')
    const current = await rows(db.from('users').select('membership_revision').eq('id', member.id).single())
    expect((await page.request.put(path, { data: { revision: current.membership_revision, name: 'Competing edit' } })).status()).toBe(200)
    await dialog.getByRole('button', { name: 'Save Changes' }).click()
    await expect(dialog.getByRole('alert')).toContainText('changed while you were editing')
    await expect(dialog.getByLabel('Full Name')).toHaveValue('Unsaved department edit')
    await expect(dialog.getByLabel('Employee ID')).toHaveValue(employeeId)
    await expect(dialog.getByRole('button', { name: 'Reload profile' })).toBeVisible()
  } finally {
    try {
      if (signedIn) {
        const current = await rows(db.from('users').select('membership_revision').eq('id', member.id).single())
        expect((await page.request.put(path, { data: { revision: current.membership_revision, name: member.name } })).status()).toBe(200)
      }
    } finally {
      if (previous) await rows(db.from('staff').upsert(previous))
      else await rows(db.from('staff').delete().eq('id', member.id))
    }
  }
})
