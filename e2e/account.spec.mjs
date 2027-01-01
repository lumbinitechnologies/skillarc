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

test('shared-notifications preference round trip, failed save recovery and independent channels without sending', async ({ page, login }) => {
  await login('student-unconfigured', '/dashboard/account/notifications');
  const toggle = page.getByRole('switch', { name: 'Due Date push notifications' });
  await expect(toggle).toBeEnabled();
  const before = await toggle.isChecked();
  await save(page, 'notifications', toggle);
  await expect(toggle).toBeChecked({ checked: !before });
  await save(page, 'notifications', toggle);
  await expect(toggle).toBeChecked({ checked: before });
  await page.route('**/api/account/notifications', route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 503, json: { error: 'Synthetic failure' } })
    : route.continue());
  await toggle.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not save settings' })).toBeVisible();
  await expect(toggle).toHaveCount(0);
  const readPreference = async () => {
    const response = await page.request.get('/api/account/notifications');
    expect(response.status()).toBe(200);
    const preference = await response.json();
    return preference.categories.find(category => category.key === 'due_date');
  };
  expect((await readPreference()).push_enabled).toBe(before);
  await page.unroute('**/api/account/notifications');
  await page.getByRole('button', { name: 'Reload preferences' }).click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked({ checked: before });
  const email = page.getByRole('switch', { name: 'Due Date email notifications' });
  const emailBefore = await email.isChecked();
  const update = (channel, expected) => page.request.put('/api/account/notifications', {
    data: { changes: [{ category: 'due_date', channel, expected, enabled: !expected }] },
  });
  try {
    const responses = await Promise.all([update('email', emailBefore), update('push', before)]);
    expect(responses.map(response => response.status())).toEqual([200, 200]);
    await page.reload();
    await expect(email).toBeChecked({ checked: !emailBefore });
    await expect(toggle).toBeChecked({ checked: !before });
    expect((await update('push', before)).status()).toBe(409);

    await page.route('**/api/account/notifications', async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      const committed = await route.fetch();
      expect(committed.status()).toBe(200);
      await route.fulfill({ status: 503, json: { error: 'Synthetic lost acknowledgement' } });
    });
    await toggle.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Could not save settings' })).toBeVisible();
    await expect(toggle).toHaveCount(0);
    expect(await readPreference()).toMatchObject({ push_enabled: before, email_enabled: !emailBefore });
    await page.unroute('**/api/account/notifications');
    await page.getByRole('button', { name: 'Reload preferences' }).click();
    await expect(toggle).toBeChecked({ checked: before });
    await expect(email).toBeChecked({ checked: !emailBefore });
  } finally {
    await page.unroute('**/api/account/notifications');
    const stored = await readPreference();
    const changes = [['email', emailBefore], ['push', before]]
      .flatMap(([channel, enabled]) => stored[channel + '_enabled'] === enabled ? [] :
        [{ category: 'due_date', channel, enabled, expected: stored[channel + '_enabled'] }]);
    if (changes.length) expect((await page.request.put('/api/account/notifications', { data: { changes } })).status()).toBe(200);
  }
});
