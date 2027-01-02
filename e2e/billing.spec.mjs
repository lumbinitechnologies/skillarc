import { test, expect } from './roles.mjs';

for (const [id, role, account] of [
  ['student-billing', 'student', 'student'],
  ['parent-billing', 'parent', 'guardian'],
  ['institution-admin-billing', 'institution-admin', 'admin'],
]) {
  test(id + ' two-invoice statement', async ({ page, login }) => {
    await login(account, '/dashboard/' + role + '/billing');
    const statement =
      role === 'institution-admin'
        ? page.getByRole('row').filter({ hasText: '[Synthetic v1] student' })
        : page;
    for (const value of ['₹975', '₹325', '₹650']) {
      await expect(statement.getByText(value, { exact: true }).first()).toBeVisible();
    }
    await expect(page.getByText(/₹888/)).toHaveCount(0);
    if (role === 'student') await expect(page.getByText('1/2 Paid', { exact: true })).toBeVisible();
    if (role === 'parent') await expect(page.getByText('33%', { exact: true })).toBeVisible();
  });
}
