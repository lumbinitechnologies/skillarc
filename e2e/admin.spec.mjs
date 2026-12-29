import { test, expect, signIn } from './roles.mjs';
test('ADM-01 department is persisted only at the managed institution', async ({
  page,
  login,
  browser,
}) => {
  await login('admin');
  const url = '/dashboard/institution-admin/departments';
  await page.goto(url);
  const name = 'Synthetic linguistics';
  const entry = page.getByRole('link', { name, exact: true });
  await expect(page.getByRole('link', { name: /Synthetic v1.*Computing/ })).toBeVisible();
  await expect(entry).toHaveCount(0);
  await page.getByPlaceholder(/ name$/i).fill('  ' + name + '  ');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(entry).toBeVisible();
  await page.reload();
  await expect(entry).toHaveCount(1);
  const other = await browser.newPage();
  try {
    await signIn(other, 'admin-au');
    await other.goto(url);
    await expect(other.getByRole('link', { name: /Synthetic v1.*Computing/ })).toBeVisible();
    await expect(other.getByRole('link', { name, exact: true })).toHaveCount(0);
  } finally {
    await other.close();
  }
});
