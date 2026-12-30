import { test, expect, signIn } from './roles.mjs';

for (const [id, account, route] of [
  ['student-placements', 'student', 'student'],
  ['faculty-placements', 'faculty', 'faculty'],
  ['hod-placements', 'hod', 'hod'],
  ['program-head-placements', 'program-head', 'program-head'],
  ['institution-admin-placement-companies-and-drives', 'admin', 'institution-admin'],
  ['organization-admin-placements', 'org-admin', 'org-admin'],
  ['super-admin-placements', 'super-admin', 'super-admin'],
]) {
  test(id + ' placement company and drive', async ({ page, login }) => {
    await login(account, '/dashboard/' + route + '/placements');
    await page.getByRole('button', { name: /^(Placement )?Drives$/i }).click();
    await expect(page.getByRole('heading', { name: 'India training partner' })).toBeVisible();
    await expect(page.getByText(/India synthetic internship/)).toBeVisible();
    const foreign = page.getByText(/Sydney synthetic internship/);
    if (account === 'super-admin') await expect(foreign).toBeVisible();
    else await expect(foreign).toHaveCount(0);
    if (account === 'org-admin') {
      await page.getByRole('button', { name: 'Register Drive' }).click();
      const company = page.getByLabel('Company recruiter');
      await expect(company.getByRole('option', { name: 'Sydney training partner' })).toHaveCount(0);
      await company.selectOption({ label: 'India training partner' });
      await page.getByLabel('Job designation').fill('Verified campus trainee');
      await page.getByRole('button', { name: 'Submit Registration' }).click();
      await expect(page.getByText(/Verified campus trainee/).first()).toBeVisible();
      await page.reload();
      await page.getByRole('button', { name: /^(Placement )?Drives$/i }).click();
      await expect(page.getByText(/Verified campus trainee/).first()).toBeVisible();
    }
  });
}

test('NAV-01 fees navigation follows the organization flag', async ({ page, login, browser }) => {
  const fees = (tab) => tab.getByRole('link', { name: 'Fees & Billing' });
  await login('student');
  await expect(fees(page).first()).toBeVisible();
  await fees(page).first().click();
  await expect(page).toHaveURL('/dashboard/student/billing');
  const sydney = await browser.newPage();
  try {
    await signIn(sydney, 'student-au');
    await expect(sydney.getByRole('link', { name: 'Timetable' }).first()).toBeVisible();
    await expect(fees(sydney)).toHaveCount(0);
  } finally {
    await sydney.close();
  }
});
