import { test as base, expect } from '@playwright/test';
import { accounts } from './accounts.mjs';

export const test = base.extend({
  login: async ({ page }, provide) => {
    await provide((name) => signIn(page, name));
  },
});
export async function signIn(page, name) {
  // Firefox can cancel the next document navigation during a Next client
  // transition. Authenticate in a sibling tab with the same isolated cookies.
  if (page.context().browser()?.browserType().name() === 'firefox') {
    const tab = await page.context().newPage();
    try {
      await authenticate(tab, name);
      await page.goto(new URL(tab.url()).pathname);
      await expect(page.getByRole('button', { name: /Log out/ }).first()).toBeVisible();
    } finally {
      await tab.close();
    }
    return;
  }
  await authenticate(page, name);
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
