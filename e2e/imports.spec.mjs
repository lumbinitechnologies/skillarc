import { test, expect, signIn } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const campus = fixtureId(100);
const endpoint = '/api/bulk-import';
const upload = (tab, entity, data, institution_id = campus) =>
  tab.request.post(endpoint, { data: { entity, institution_id, rows: data } });
const departments = name => rows(fixtures().from('departments').select('id,institution_id,name').eq('name', name));

test('institution-admin-imports-and-partial-errors CSV row errors, exact retry and tenant boundary', async ({
  page, login, browser,
}) => {
  await login('admin', '/dashboard/institution-admin/departments');
  const dept = 'Synthetic Studio, Arts';
  const csv = ['name,notes', '"' + dept + '",valid', ',missing', '"' + dept + '",duplicate'].join('\r\n');
  await page.getByRole('button', { name: 'Import CSV' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'studio.csv', mimeType: 'text/csv', buffer: Buffer.from(csv),
  });
  await expect(dialog.getByText('3 rows ready to import')).toBeVisible();
  const result = async () => {
    const response = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Import CSV' }).click();
    return (await response).json();
  };
  const first = await result();
  expect.soft(first).toMatchObject({ createdCount: 1, failedRows: 1, skippedCount: 1 });
  const stored = await departments(dept);
  expect(stored).toMatchObject([{ name: dept, institution_id: campus }]);
  await expect(dialog).toBeVisible();
  {
    const error = dialog.getByRole('alert');
    await expect(error).toContainText(/row 3/i);
    await expect(error).toContainText(/name/i);
    expect(await result()).toMatchObject({ createdCount: 0, failedRows: 1, skippedCount: 2 });
    expect(await departments(dept)).toEqual(stored);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  }
  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: dept })).toHaveCount(1);
  const programs = [
    { name: 'Synthetic Arts Studio', department_name: dept },
    { name: 'Invalid Studio', department_name: 'Missing dependency' },
    { name: 'Synthetic Arts Studio', department_name: dept },
  ];
  const saved = () => rows(fixtures().from('programs').select('id,name,department_id').in('name', programs.map(r => r.name)));
  const created = await (await upload(page, 'programs', programs)).json();
  expect.soft(created).toMatchObject({ createdCount: 1, failedRows: 1, skippedCount: 1 });
  const before = await saved();
  expect.soft(before).toMatchObject([{ name: programs[0].name, department_id: stored[0].id }]);
  const retry = await (await upload(page, 'programs', programs)).json();
  expect.soft(retry).toMatchObject({ createdCount: 0, failedRows: 1, skippedCount: 2 });
  expect.soft(await saved()).toEqual(before);
  for (const user of ['admin-au', 'hod', 'program-head', 'student']) {
    const other = await browser.newPage();
    try {
      await signIn(other, user);
      const name = 'Unrelated ' + user;
      const response = await upload(other, 'departments', [{ name }]);
      expect.soft(response.status(), user).toBe(403);
      expect.soft(await rows(fixtures().from('departments').select('id').ilike('name', name))).toEqual([]);
    } finally {
      await other.close();
    }
  }
});
