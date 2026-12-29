import { test, expect } from './roles.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

test('PUB-01 mobile keyboard tracking validation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/apply');
  const link = page.getByRole('link', { name: /Application Tracker/ });
  await link.focus();
  await expect(link).toBeFocused();
  await link.press('Enter');
  await expect(page).toHaveURL('/apply/status');
  const input = page.getByPlaceholder(/Enter Reference Code/);
  await input.press('Enter');
  await expect(page.getByText('Enter an application reference or email.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Track Application' })).toBeEnabled();
});
test('PUB-02 application validation and authorized review queue', async ({ request, page, login }) => {
  const path = '/api/admissions/public-apply';
  const data = {
    institution_id: fixtureId(100),
    program_id: fixtureId(102),
    first_name: 'Synthetic',
    last_name: 'Applicant',
    email: 'candidate@skillarc-fixtures.invalid',
  };
  expect((await request.post(path, { data: {} })).status()).toBe(400);
  expect((await request.post(path, { data: { ...data, program_id: fixtureId(202) } })).status()).toBe(
    400,
  );
  const response = await request.post(path, { data });
  expect(response.status()).toBe(201);
  const { applicationId, referenceCode } = await response.json();
  expect(referenceCode).toMatch(/^APP-\d{4}-\d{4}$/);
  await login('admin');
  const list = await page.request.get('/api/admissions');
  expect(list.status()).toBe(200);
  const { applications } = await list.json();
  expect(applications).toHaveLength(1);
  expect(applications[0]).toMatchObject({ ...data, id: applicationId, status: 'APPLIED' });
});
