import { test as base, expect } from '@playwright/test';
import { accounts } from './accounts.mjs';

export const test = base.extend({
  login: async ({ page }, provide) => {
    await provide((name) => signIn(page, name));
  },
});
export async function signIn(page, name) {
  const account = accounts.find((a) => a.name === name);
  await page.goto('/auth/login');
  await page.getByPlaceholder('institutional.email@edu.com').fill(account.email);
  await page.getByPlaceholder('Enter your password').fill(process.env.WEB_TEST_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 60000 });
}
export { expect };
