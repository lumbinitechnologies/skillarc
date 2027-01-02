import { test, expect } from './roles.mjs';

test('visitor-public-site-navigation mobile menu destinations', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
  );
  for (const [path, heading] of [
    ['platform', /architecture/i],
    ['solutions', /academic role/i],
    ['features', /scheduling/i],
    ['resources', /telemetry/i],
    ['about', /redefining/i],
  ]) {
    await page.goto('/');
    const menu = page.getByRole('button', { name: /menu/i });
    await menu.press('Enter');
    const link = page.getByRole('link', { name: new RegExp('0[1-5].*' + path, 'i') });
    await expect(link).toHaveAttribute('href', '/' + path);
    await link.press('Enter');
    await expect(page).toHaveURL('/' + path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
  await page.goto('/');
  await page
    .getByRole('banner')
    .getByRole('link', { name: /Log In/i })
    .click();
  await expect(page).toHaveURL('/auth/login');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
});
