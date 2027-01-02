import { emailCode } from './mail.mjs';
import { fixtures, rows } from './local.mjs';
import { test, expect, signIn } from './roles.mjs';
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
  await expect(page.getByText('Enter your full application reference.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Track Application' })).toBeEnabled();
});
test('visitor-track-submitted-reference unknown reference can be corrected', async ({ page }) => {
  await page.goto('/apply/status');
  const input = page.getByPlaceholder(/Enter Reference Code/);
  await input.fill('APP-1900-0000');
  await input.press('Enter');
  await expect(page.getByText(/If the details match/)).toBeVisible();
  const code = page.getByLabel('Verification code');
  await expect(code).toBeFocused();
  await code.fill('00000000');
  await code.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: /could not be verified/ })).toBeVisible();
  await expect(page.getByText(/identity check/)).toBeVisible();
  await expect(input).toBeEditable();
  await input.fill('');
  await input.press('Enter');
  await expect(page.getByText('Enter your full application reference.')).toBeVisible();
  await expect(code).toHaveCount(0);
  await expect(page.getByText(/could not be verified/)).toHaveCount(0);
});

test('PUB-02 application validation and authorized review queue', async ({
  request,
  page,
  login,
  browser,
}) => {
  const path = '/api/admissions/public-apply';
  const campus = fixtureId(100);
  const intake = fixtureId(1716);
  const db = fixtures();
  const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  await rows(db.from('intakes').insert({
    id: intake, institution_id: campus, name: 'Public tracking fixture',
    start_date: day(-2), end_date: day(30), capacity: 2, admissions_open: true,
  }));
  const data = {
    institution_id: campus,
    program_id: fixtureId(102),
    intake_id: intake,
    first_name: 'Synthetic',
    last_name: 'Applicant',
    email: 'candidate@skillarc-fixtures.invalid',
  };
  expect((await request.post(path, { data: {} })).status()).toBe(400);
  expect(
    (await request.post(path, { data: { ...data, program_id: fixtureId(202) } })).status(),
  ).toBe(400);
  const response = await request.post(path, { data });
  expect(response.status()).toBe(201);
  const { applicationId, referenceCode } = await response.json();
  expect(referenceCode).toMatch(/^APP-\d{4}-[0-9A-F]{32}$/);
  await page.goto('/apply/status');
  const tracking = page.getByPlaceholder(/Enter Reference Code/);
  await tracking.fill(referenceCode);
  await tracking.press('Enter');
  const code = page.getByLabel('Verification code');
  await expect(code).toBeFocused();
  await code.fill('00000000');
  await code.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: /could not be verified/ })).toBeVisible();
  await code.fill(await emailCode(data.email));
  await code.press('Enter');
  await expect(page.getByRole('heading', { name: 'Synthetic Applicant' })).toBeVisible();
  await expect(page.getByText('APPLIED', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('[Synthetic v1] Applied Computing', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: /could not be verified/ })).toHaveCount(0);
  await expect(page).toHaveURL('/apply/status');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Synthetic Applicant' })).toHaveCount(0);
  await expect(page.getByLabel('Application reference')).toHaveValue('');
  expect((await request.get('/api/admissions')).status()).toBe(401);
  for (const account of ['student', 'admin-au']) {
    const other = await browser.newPage();
    try {
      await signIn(other, account);
      const response = await other.request.get('/api/admissions');
      expect(response.status()).toBe(account === 'student' ? 403 : 200);
      const body = await response.json();
      if (account === 'student') expect(body.applications).toBeUndefined();
      else {
        expect(Array.isArray(body.applications)).toBe(true);
        expect(body.applications.some((app) => app.id === applicationId)).toBe(false);
        expect(body.applications.every((app) => app.institution_id === fixtureId(200))).toBe(true);
      }
    } finally {
      await other.close();
    }
  }
  await login('admin');
  const list = await page.request.get('/api/admissions');
  expect(list.status()).toBe(200);
  const { applications } = await list.json();
  const matching = applications.filter(app => app.id === applicationId);
  expect(matching).toHaveLength(1);
  expect(matching[0]).toMatchObject({ ...data, id: applicationId, status: 'APPLIED' });
});
