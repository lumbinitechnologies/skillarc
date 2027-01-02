import { test, expect, signIn } from './roles.mjs';

test('LEV-01 invalid range, student submission and advisor approval persist', async ({
  page,
  login,
  browser,
}) => {
  const reason = 'Synthetic study visit';
  await login('student-au');
  const open = async () => {
    await page.goto('/dashboard/student/attendance');
    await page.getByRole('button', { name: 'Leave Application', exact: true }).click();
  };
  await open();
  const dates = page.locator('input[type="date"]');
  await expect(dates).toHaveCount(2);
  const day = (n) => new Date(Date.now() + 86400000 * n).toISOString().slice(0, 10);
  await dates.first().fill(day(9));
  await dates.last().fill(day(8));
  const submit = page.getByRole('button', { name: 'Submit Leave Application' });
  await submit.click();
  await expect(page.getByText('The from-date cannot be after the to-date.')).toBeVisible();
  await dates.last().fill(day(10));
  await page.getByPlaceholder(/Medical fever/).fill(reason);
  await submit.click();
  await expect(page.getByText(reason, { exact: true })).toBeVisible();
  await open();
  await expect(page.getByText(reason, { exact: true })).toBeVisible();
  const advisor = await browser.newPage();
  try {
    await signIn(advisor, 'faculty-au');
    await advisor.goto('/dashboard/faculty/attendance');
    await advisor.getByRole('button', { name: /Student Leave Requests/ }).click();
    const approval = advisor.getByRole('button', { name: 'Approve Leave' });
    const row = advisor.locator('div').filter({ has: approval }).filter({ hasText: reason }).last();
    await row.getByRole('button', { name: 'Approve Leave' }).click();
    await expect(
      advisor.getByRole('status').filter({ hasText: /decision|leave application/i }),
    ).toContainText(/approved successfully/i);
    await advisor.getByRole('button', { name: 'Approved (1)', exact: true }).click();
    await expect(advisor.getByText(new RegExp(reason))).toBeVisible();
  } finally {
    await advisor.close();
  }
  await open();
  await expect(page.getByText(reason, { exact: true })).toBeVisible();
  await expect(page.getByText('Approved', { exact: true })).toHaveCount(1);
});
