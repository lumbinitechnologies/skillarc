import { test, expect } from './roles.mjs';

for (const [id, account, route] of [
  ['student-events', 'student', 'student'],
  ['parent-events', 'guardian', 'parent'],
  ['faculty-events', 'faculty', 'faculty'],
  ['hod-events', 'hod', 'hod'],
  ['program-head-events', 'program-head', 'program-head'],
  ['institution-admin-events', 'admin', 'institution-admin'],
  ['organization-admin-events', 'org-admin', 'org-admin'],
  ['super-admin-events', 'super-admin', 'super-admin'],
]) {
  test(id + ' scoped event details', async ({ page, login }) => {
    await login(account, '/dashboard/' + route + '/events');
    const event = (name) =>
      page.getByRole('heading', { level: 4, name: name + ' synthetic open day' });
    await expect(event('India')).toBeVisible();
    if (account === 'super-admin') await expect(event('Sydney')).toBeVisible();
    else await expect(page.getByText('Sydney synthetic open day', { exact: true })).toHaveCount(0);
    await event('India').click();
    await expect(
      page.getByRole('heading', { level: 2, name: 'India synthetic open day' }),
    ).toBeVisible();
    await expect(
      page.getByText('Workshop details for India', { exact: true }).first(),
    ).toBeVisible();
    await expect(page.getByText('India workshop hall', { exact: true }).first()).toBeVisible();
  });
}
