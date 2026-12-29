import { test, expect } from './roles.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';
const subject = 'Data structures and practical problem solving';
test('STU-01 enrolled subject and tenant boundary', async ({ page, login }) => {
  await login('student');
  await page.goto('/dashboard/student/subjects');
  const link = page.getByRole('link', { name: /SYN101/ });
  await expect(link).toContainText(subject);
  await expect(link).toHaveAttribute('href', '/dashboard/student/subjects/' + fixtureId(104));
  await link.click();
  await expect(page).toHaveURL('/dashboard/student/subjects/' + fixtureId(104));
  await expect(page.getByRole('heading', { name: new RegExp(subject) })).toBeVisible();
  await page.goto('/dashboard/student/subjects/' + fixtureId(204));
  await expect(page).toHaveURL('/dashboard/student/subjects');
  await expect(link).toHaveCount(1);
});

test('FAC-01 assigned section and foreign subject denial', async ({ page, login }) => {
  await login('faculty');
  await page.goto('/dashboard/faculty/subjects');
  const link = page.getByRole('link', { name: /SYN101/ });
  await expect(link).toContainText('Section A');
  await link.click();
  await expect(page).toHaveURL('/dashboard/faculty/subjects/' + fixtureId(104));
  await expect(page.getByText(new RegExp(subject)).first()).toBeVisible();
  await page.goto('/dashboard/faculty/subjects/' + fixtureId(204));
  await expect(page).toHaveURL('/dashboard/faculty/subjects');
  await expect(link).toHaveCount(1);
});
for (const [role, id] of [
  ['student', 'STU-02'],
  ['faculty', 'FAC-02'],
]) {
  test(id + ' weekday timetable', async ({ page, login }) => {
    await login(role);
    await page.goto('/dashboard/' + role + '/timetable');
    await expect(page.getByText('Synthetic room 101', { exact: true })).toHaveCount(5);
    await expect(page.getByText('SYN101', { exact: true })).toHaveCount(5);
    await expect(page.getByText('Synthetic room 202')).toHaveCount(0);
  });
}
test('STU-03 attendance and pending leave', async ({ page, login }) => {
  await login('student');
  await page.goto('/dashboard/student/attendance');
  await expect(page.getByText('1 of 1 sessions marked')).toBeVisible();
  await expect(page.getByText('1 Attended')).toBeVisible();
  await page.getByRole('button', { name: /Leave Application/ }).click();
  await expect(page.getByText(/Example leave/)).toBeVisible();
  await expect(page.getByText('Pending Review', { exact: true }).first()).toBeVisible();
});
for (const [id, role] of [
  ['FAC-03', 'faculty'],
  ['HOD-02', 'hod'],
  ['PH-02', 'program-head'],
]) {
  test(id + ' schedule and extra period selection', async ({ page, login }) => {
    await login(role);
    await page.goto('/dashboard/faculty/attendance');
    const date = page.locator('input[type=date]');
    const monday = new Date((await date.getAttribute('max')) + 'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    await date.fill(monday.toISOString().slice(0, 10));
    await expect(page.getByText('Scheduled periods')).toBeVisible();
    await expect(page.getByText('Extra periods')).toBeVisible();
    const one = page.getByRole('button', { name: /Period 1.*09:00/ });
    const two = page.getByRole('button', { name: /Period 2.*10:15/ });
    await one.click();
    await expect(one).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('SYN-student', { exact: true })).toBeVisible();
    await two.press('Enter');
    await expect(two).toHaveAttribute('aria-pressed', 'true');
    await expect(one).toHaveAttribute('aria-pressed', 'false');
  });
}
test('STU-04 coursework, feedback and feed', async ({ page, login }) => {
  await login('student');
  await page.goto('/dashboard/student/subjects/' + fixtureId(104));
  await page.getByRole('button', { name: 'Assignments', exact: true }).click();
  await expect(page.getByText(/Regular practice/).first()).toBeVisible();
  await expect(page.getByText(/Graded: 85/).first()).toBeVisible();
  await expect(page.getByText(/Quiz summary/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Feed', exact: true }).click();
  await expect(page.getByText('Read the practice material before class.')).toBeVisible();
});
test('STU-05 no section', async ({ page, login }) => {
  await login('empty');
  await page.goto('/dashboard/student/subjects');
  await expect(page.getByText('No subjects assigned')).toBeVisible();
  await expect(page.getByRole('link', { name: /SYN101/ })).toHaveCount(0);
});

test('STU-06 Sydney week selection isolates classes', async ({ page, login }) => {
  await login('student-au');
  await page.goto('/dashboard/student/timetable');
  const second = page.getByRole('button', { name: /Week 2/ });
  await second.click();
  const room = page.getByText('Synthetic room 202', { exact: true });
  await expect(room).toHaveCount(5);
  await expect(page.getByText('Synthetic room 101', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /Week 1/ }).click();
  await expect(room).toHaveCount(0);
  await second.click();
  await expect(room).toHaveCount(5);
});

for (const [id, account, role] of [
  ['student-withdrawn-browser-access', 'withdrawn', 'student'],
  ['faculty-unassigned-same-campus-denial', 'unassigned', 'faculty'],
]) {
  test(id + ' list and detail agree on access', async ({ page, login }) => {
    await login(account);
    const list = '/dashboard/' + role + '/subjects';
    await page.goto(list);
    const empty = page.getByText('No subjects assigned', { exact: true });
    await expect(empty).toBeVisible();
    await expect(page.getByRole('link', { name: /SYN101/ })).toHaveCount(0);
    await page.goto(list + '/' + fixtureId(104));
    await expect(page).toHaveURL(list);
    await expect(empty).toBeVisible();
    await expect(page.getByText(/Regular practice/)).toHaveCount(0);
  });
}
