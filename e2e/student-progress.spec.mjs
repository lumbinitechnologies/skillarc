import { test, expect } from './roles.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

test('student-attendance-calculator rounding never awards eligibility', async ({ page, login }) => {
  await login('student-unconfigured');
  await page.goto('/dashboard/student/attendance');
  await expect(page.getByText('38 of 51 sessions marked')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Attendance Recovery Action' })).toBeVisible();
  await expect(page.getByText('1 consecutive class', { exact: true })).toBeVisible();
  await expect(page.getByText('Safe Standing Status')).toHaveCount(0);
});

test('student-task-list each pending assignment has a working route', async ({ page, login }) => {
  await login('student');
  await page.goto('/dashboard/student/todo');
  await expect(page.getByText('5 pending', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Regular practice/ })).toHaveCount(0);
  const subject = '/dashboard/student/subjects/' + fixtureId(104) + '/assignments/';
  for (const [id, label] of [
    [141, 'Quiz summary'],
    [142, 'Coding summary'],
    [143, 'No deadline'],
    [144, 'Ambiguous deadline'],
    [149, 'Overdue practice'],
  ]) {
    const entry = page.getByRole('link', { name: new RegExp(label) });
    await expect(entry).toHaveAttribute('href', subject + fixtureId(id));
  }
  await page.getByRole('link', { name: /Coding summary/ }).click();
  await expect(page).toHaveURL(subject + fixtureId(142));
  await expect(page.getByText(/Coding summary/).first()).toBeVisible();
});

test('student-dashboard-totals do not round up to eligibility', async ({ page, login }) => {
  await login('student-unconfigured');
  await expect(page.getByText('38/51 sessions', { exact: true })).toBeVisible();
  await expect(page.getByText('Shortage Risk', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Safe ≥75%', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Attendance Rate.*38\/51/ })).toContainText('74.5%');
  await expect(page.getByRole('link', { name: /SYN101.*38\/51/ })).toContainText('74.5%');
});
