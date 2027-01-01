import { test, expect, signIn } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { person } from './course.mjs';
import { messages } from './mail.mjs';
import { randomUUID } from 'node:crypto';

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


test('shared-notification-inbox owned unread totals, failed acknowledgement and a limited simulation', async ({ page, login, browser }) => {
  const owner = await person('student-unconfigured');
  const other = await browser.newPage();
  const db = fixtures();
  const inbox = '/api/notifications';
  const testPath = '/api/account/notifications/test';
  const email = 'student-unconfigured@skillarc-fixtures.invalid';
  const initialUnread = await rows(db.from('notifications').select('id').eq('user_id',owner).eq('is_read',false));
  const seeded = Array.from({ length: 31 }, (_, i) => ({
    id: randomUUID(), user_id: owner, title: 'Synthetic notice ' + i, message: 'Owned inbox fixture',
    link: i === 30 ? 'https://outside.invalid/untrusted' : '/dashboard/student',
    is_read: false, created_at: new Date(Date.now() + i * 1000).toISOString(),
  }));
  const newest = seeded.at(-1);
  const preferenceQuery = () => db.from('notification_preferences').select('user_id,category,email_enabled,push_enabled')
    .eq('user_id',owner).eq('category','announcements');
  const [original] = await rows(preferenceQuery());
  const simulated = 'SkillArc Notification Test';
  const count = async () => {
    const response = await page.request.get(inbox);
    expect(response.status()).toBe(200);
    return response.json();
  };
  try {
    await rows(db.from('notifications').insert(seeded));
    await login('student-unconfigured');
    await signIn(other,'student');
    expect((await other.request.patch(inbox,{data:{id:newest.id}})).status()).toBe(404);
    const first = await count();
    expect(first.notifications).toHaveLength(30);
    expect(first.unreadCount).toBe(initialUnread.length + 31);
    expect(first.notifications.find(row=>row.id===newest.id).link).toBeNull();
    await page.getByRole('button',{name:'Notifications',exact:true}).click();
    await expect(page.getByText((initialUnread.length + 31) + ' new',{exact:true})).toBeVisible();
    const notice = page.getByText(newest.title,{exact:true});
    await page.route('**/api/notifications', route => route.request().method()==='PATCH'
      ? route.fulfill({ status: 503, json: { error: 'Synthetic read acknowledgement failure' } }) : route.continue());
    await notice.click();
    await expect(page.getByRole('alert').filter({hasText:'Could not mark the notification read'})).toBeVisible();
    expect((await count()).unreadCount).toBe(initialUnread.length + 31);
    await page.unroute('**/api/notifications');
    await notice.click();
    await expect(page.getByText((initialUnread.length + 30) + ' new',{exact:true})).toBeVisible();
    await expect(page).toHaveURL('/dashboard/student');
    await page.getByRole('button',{name:'Mark all as read',exact:true}).click();
    await expect.poll(async()=> (await count()).unreadCount).toBe(0);
    expect(await rows(db.from('notifications').select('id').in('id',seeded.map(row=>row.id)).eq('is_read',false))).toEqual([]);
    const mailBefore = (await messages(email)).length;
    await rows(db.from('notification_preferences').upsert({ user_id: owner, category: 'announcements',
      push_enabled: true, email_enabled: true },{onConflict:'user_id,category'}));
    expect((await page.request.post(testPath,{data:{message:'Do not dispatch'}})).status()).toBe(400);
    await page.goto('/dashboard/account/notifications');
    const simulatedResponse = page.waitForResponse(response => response.url().endsWith(testPath) && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Run notification simulation' }).click();
    const simulation = await simulatedResponse;
    await expect(page.getByText('An in-app test was saved.')).toBeVisible();
    await expect(page.getByText('Simulated only; no email was sent.')).toBeVisible();
    expect(simulation.status()).toBe(200);
    const outcome = await simulation.json();
    expect(outcome).toMatchObject({simulated:true,pushSaved:true,emailEnabled:true});
    expect(outcome.emailSent).not.toBe(true);
    expect((await page.request.post(testPath)).status()).toBe(429);
    expect(await rows(db.from('notifications').select('id').eq('user_id',owner).eq('title',simulated))).toHaveLength(1);
    expect(await messages(email)).toHaveLength(mailBefore);
  } finally {
    await page.unroute('**/api/notifications');
    await rows(db.from('notifications').delete().in('id',seeded.map(row=>row.id)));
    await rows(db.from('notifications').delete().eq('user_id',owner).eq('title',simulated));
    if(initialUnread.length) await rows(db.from('notifications').update({is_read:false}).in('id',initialUnread.map(row=>row.id)));
    if(original) await rows(db.from('notification_preferences').upsert(original,{onConflict:'user_id,category'}));
    else await rows(db.from('notification_preferences').delete().eq('user_id',owner).eq('category','announcements'));
    await other.close();
  }
});
