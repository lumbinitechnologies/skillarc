import { test as base, expect } from '@playwright/test';
import { accounts } from './accounts.mjs';

export const test = base.extend({
  login: async ({ page }, provide) => {
    await provide((name, destination) => signIn(page, name, destination));
  },
});
export async function signIn(page, name, destination) {
  // Firefox can cancel the next document navigation during a Next client
  // transition. Authenticate in a sibling tab with the same isolated cookies.
  if (destination && page.context().browser()?.browserType().name() === 'firefox') {
    const tab = await page.context().newPage();
    try {
      await authenticate(tab, name);
      await page.goto(destination);
      await expect(page.getByRole('button', { name: /Log out/ }).first()).toBeVisible();
    } finally {
      await tab.close();
    }
    return;
  }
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
