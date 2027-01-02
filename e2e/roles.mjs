import { test as base, expect } from '@playwright/test';
import { accounts } from './accounts.mjs';

export const test = base.extend({
  login: async ({ page }, provide) => {
    await provide((name, destination) => signIn(page, name, destination));
  },
});
export async function signIn(page, name, destination) {
  // Keep the authenticated session in the page's own isolated context.
  // A context created by browser.newPage() cannot open sibling tabs.
  await authenticate(page, name);
  if (destination) await page.goto(destination);
}
async function authenticate(page, name) {
  const account = accounts.find((a) => a.name === name);
  await page.goto('/auth/login');
  await page.getByPlaceholder('institutional.email@edu.com').fill(account.email);
  await page.getByPlaceholder('Enter your password').fill(process.env.WEB_TEST_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const route = account.role.toLowerCase().replaceAll('_', '-');
  await expect(page).toHaveURL('/dashboard/' + route, { timeout: 60000 });
  await expect(page.getByRole('button', { name: /Log out/ }).first()).toBeVisible();
}
export { expect };
