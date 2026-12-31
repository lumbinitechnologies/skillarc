import { test, expect } from './roles.mjs';

async function save(page, endpoint, button) {
  const response = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/account/' + endpoint &&
      res.request().method() === 'PUT',
  );
  await button.click();
  expect((await response).ok()).toBe(true);
  if (endpoint !== 'notifications') {
    await expect(page.getByRole('status').filter({hasText: endpoint === 'profile' ? 'Profile saved.' : 'Settings saved.'})).toBeVisible();
    await expect(button).toBeEnabled();
  }
  await page.reload();
}

test('shared-profile-changes own introduction survives reload', async ({ page, login }) => {
  await login('unassigned', '/dashboard/account/profile');
  const bio = page.getByPlaceholder(/A short introduction/);
  const intro = 'Synthetic introduction for an instructor.';
  await bio.fill(intro);
  await save(page, 'profile', page.getByRole('button', { name: /Save Changes/i }));
  await expect(bio).toHaveValue(intro);
});

test('shared-settings-persistence display name and protected full name', async ({
  page,
  login,
}) => {
  await login('empty', '/dashboard/account/settings');
  const full = page.getByRole('textbox', { name: 'Full name' });
  const display = page.getByRole('textbox', { name: 'Display name' });
  await expect(full).toBeDisabled();
  const before = await full.inputValue();
  expect(before).toContain('[Synthetic v1]');
  await display.fill('Synthetic display');
  await save(page, 'settings', page.getByRole('button', { name: /Save changes/i }));
  await expect(display).toHaveValue('Synthetic display');
  await expect(full).toHaveValue(before);
});

test('shared-notifications preference round trip without sending', async ({ page, login }) => {
  await login('student-unconfigured', '/dashboard/account/notifications');
  const toggle = page.getByRole('switch', { name: 'Due Date push notifications' });
  await expect(toggle).toBeEnabled();
  const before = await toggle.isChecked();
  await save(page, 'notifications', toggle);
  await expect(toggle).toBeChecked({ checked: !before });
  await save(page, 'notifications', toggle);
  await expect(toggle).toBeChecked({ checked: before });
});
