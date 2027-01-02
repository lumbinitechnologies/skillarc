import { test, expect } from './roles.mjs';

test('super-admin-institutions search and clear', async ({ page, login }) => {
  await login('super-admin', '/dashboard/super-admin/institutions');
  const india = page.getByRole('row').filter({ hasText: 'India example campus' });
  const sydney = page.getByRole('row').filter({ hasText: 'Sydney example campus' });
  await expect(india).toContainText('India organization');
  await expect(sydney).toContainText('Australia organization');
  const search = page.getByPlaceholder(/Search name or code/);
  await search.fill('Sydney');
  await expect(sydney).toBeVisible();
  await expect(india).toHaveCount(0);
  await search.clear();
  await expect(india).toBeVisible();
});

test('super-admin-organization-admins assigned organization and filter', async ({
  page,
  login,
}) => {
  await login('super-admin', '/dashboard/super-admin/org-admins');
  const row = page.getByRole('row').filter({ hasText: '[Synthetic] org-admin' });
  await expect(row).toContainText('India organization');
  const search = page.getByPlaceholder(/Search name or email/);
  await search.fill('no-match');
  await expect(row).toHaveCount(0);
  await search.clear();
  await expect(row).toContainText('org-admin@skillarc-fixtures.invalid');
});

test('program-head-courses assigned faculty and section', async ({ page, login }) => {
  await login('program-head', '/dashboard/program-head/courses');
  const course = page.getByRole('button', { name: /SYN101/ });
  await expect(course).toContainText('Applied Computing');
  await course.click();
  await expect(page.getByText(/Section A/).first()).toBeVisible();
  await expect(page.getByText('[Synthetic v1] faculty', { exact: true }).first()).toBeVisible();
});

test('super-admin-lower-role-denial organization administrator page', async ({ page, login }) => {
  await login('student', '/dashboard/super-admin/org-admins');
  await expect(page).not.toHaveURL('/dashboard/super-admin/org-admins');
  await expect(page.getByRole('button', { name: /New Org Admin/ })).toHaveCount(0);
  await expect(page.getByText('org-admin@skillarc-fixtures.invalid')).toHaveCount(0);
});
