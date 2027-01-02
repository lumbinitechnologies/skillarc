import { test, expect } from './roles.mjs';

test('SES-02 login waits for the interactive form', async ({ browser }) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  try {
    await page.goto('/auth/login');
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeDisabled({
      timeout: 2000,
    });
    await expect(page.getByRole('link', { name: 'Forgot password?' })).toHaveAttribute(
      'href',
      '/auth/forgot-password',
    );
  } finally {
    await page.close();
  }
});
