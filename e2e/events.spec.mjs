import { fixtureId } from '../scripts/fixtures/academic.mjs';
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
    if (account === 'org-admin') {
      const list = await page.request.get('/api/events');
      expect(list.ok()).toBeTruthy();
      const ids = (await list.json()).map((row) => row.id);
      expect(ids).toContain(fixtureId(820));
      expect(ids).not.toContain(fixtureId(821));
      const outside = '/api/events/' + fixtureId(821);
      expect((await page.request.patch(outside, { data: { title: 'Denied' } })).status()).toBe(404);
      expect((await page.request.delete(outside)).status()).toBe(404);
    }
    if (account === 'super-admin') {
      const response = await page.request.get('/api/events');
      const other = (await response.json()).find((row) => row.id === fixtureId(821));
      expect(other.title).toBe('Sydney synthetic open day');
    }
    await event('India').click();
    await expect(
      page.getByRole('heading', { level: 2, name: 'India synthetic open day' }),
    ).toBeVisible();
    await expect(
      page.getByText('Workshop details for India', { exact: true }).first(),
    ).toBeVisible();
    await expect(page.getByText('India workshop hall', { exact: true }).first()).toBeVisible();
    if (account === 'org-admin') {
      await page.reload();
      await page.getByRole('button', { name: 'Schedule Event' }).click();
      const campuses = page.getByLabel('Event campus');
      await expect(campuses.getByRole('option', { name: /Sydney/ })).toHaveCount(0);
      await campuses.selectOption(fixtureId(100));
      await expect(campuses).toHaveValue(fixtureId(100));
    }
  });
}
