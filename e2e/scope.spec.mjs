import { fixtureId } from '../scripts/fixtures/academic.mjs';
import { test, expect, signIn } from './roles.mjs';
import { verifyAcademicSmoke } from '../scripts/ci/academic-smoke.mjs';
test('API-01 academic HTTP contracts', async ({ baseURL }) => {
  await verifyAcademicSmoke({
    origin: baseURL,
    authOrigin: 'http://127.0.0.1:58521',
    publicKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    password: process.env.WEB_TEST_PASSWORD,
    headers: {},
  });
});
test('PAR-01 linked assignment feedback', async ({ page, login }) => {
  await login('guardian', '/dashboard/parent/assignments');
  await page.getByRole('button', { name: /Regular practice/ }).click();
  await expect(page.getByText(/Reviewed example/)).toBeVisible();
});
test('PAR-02 unrelated guardian has no work', async ({ page, login }) => {
  await login('unlinked', '/dashboard/parent/assignments');
  await expect(page.getByText('No student linked yet.')).toBeVisible();
  await expect(page.getByText(/Regular practice/)).toHaveCount(0);
});
for (const [id, role] of [
  ['HOD-01', 'hod'],
  ['PH-01', 'program-head'],
]) {
  test(id + ' campus roster', async ({ page, login }) => {
    await login(role, '/dashboard/' + role + '/students');
    await expect(page.getByText('[Synthetic v1] student', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('[Synthetic v1] student-au', { exact: true })).toHaveCount(0);
  });
}
test('ORG-01 organization campuses', async ({ page, login }) => {
  await login('org-admin');
  await expect(page.getByText(/India example campus/).first()).toBeVisible();
  await expect(page.getByText(/Sydney example campus/)).toHaveCount(0);
});
test('SUP-01 multiple organizations', async ({ page, login }) => {
  await login('super-admin', '/dashboard/super-admin/organizations');
  for (const name of ['India', 'Australia'])
    await expect(
      page.getByText('[Synthetic v1] ' + name + ' organization', { exact: true }).first(),
    ).toBeVisible();
});
test('SES-01 logout and protected revisit', async ({ page, login }) => {
  await login('student');
  await page
    .getByRole('button', { name: /Log out/ })
    .first()
    .click();
  await expect(page).toHaveURL('/auth/login');
  await page.goto('/dashboard/student/subjects');
  await expect(page).toHaveURL('/auth/login');
  await expect(page.getByRole('link', { name: /SYN101/ })).toHaveCount(0);
});

test('PAR-03 linked attendance', async ({ page, login }) => {
  await login('guardian', '/dashboard/parent/attendance');
  await expect(page.getByText(/SYN101 · 1\/1 classes/)).toBeVisible();
  await expect(
    page.getByText(/Data structures and practical problem solving/).first(),
  ).toBeVisible();
});
test('PAR-04 linked timetable', async ({ page, login }) => {
  await login('guardian', '/dashboard/parent/timetable');
  await page.getByRole('button', { name: /week/i }).click();
  await expect(page.getByText('SYN101', { exact: true })).toHaveCount(5);
});

test('hod-department-only-isolation campus and department rosters', async ({
  page,
  login,
  browser,
}) => {
  const campus = await browser.newPage();
  const other = '[Synthetic] neighbor';
  try {
    await signIn(campus, 'admin', '/dashboard/institution-admin/students');
    const campusRoster = await campus.request.get('/api/students?search=neighbor');
    expect(campusRoster.status()).toBe(200);
    expect((await campusRoster.json()).students.map(row => row.name)).toContain(other);
  } finally {
    await campus.close();
  }
  await login('hod', '/dashboard/hod/students');
  await expect(page.getByText('[Synthetic v1] student', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(other, { exact: true })).toHaveCount(0);
  const roster = await page.request.get('/api/students');
  expect(roster.ok()).toBeTruthy();
  const names = (await roster.json()).students.map((row) => row.name);
  expect(names).toContain('[Synthetic v1] student');
  expect(names).not.toContain(other);
  const searchOther = await page.request.get('/api/students?search=neighbor');
  expect(searchOther.status()).toBe(200);
  expect((await searchOther.json()).students).toHaveLength(0);
  const outside = await page.request.get('/api/students?department_id=' + fixtureId(701));
  expect(outside.status()).toBe(403);
  await page.goto('/dashboard/hod/sections');
  await expect(page.getByRole('heading', { name: 'Section [Synthetic v1] Section A', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Section [Synthetic] Section B', exact: true })).toHaveCount(0);
});
