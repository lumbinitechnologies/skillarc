import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

export async function messages(email) {
  const url = process.env.RESEND_BASE_URL;
  assert.equal(url, 'http://127.0.0.1:38524');
  assert.ok(process.env.RESEND_API_KEY?.startsWith('re_fixture_'));
  const response = await fetch(url + '/inbox?to=' + encodeURIComponent(email), {
    headers: { authorization: 'Bearer ' + process.env.RESEND_API_KEY },
  });
  assert.equal(response.status, 200);
  return response.json();
}

export async function emailCode(email, purpose = 'track', index = 0) {
  const delivered = async () => (await messages(email)).filter(mail =>
    mail.subject === 'SkillArc verification to ' + purpose + ' your ' + (purpose === 'track' ? 'application' : 'offer'));
  await expect.poll(async () => (await delivered()).length, { message: 'Expected local verification delivery' })
    .toBe(index + 1);
  const text = (await delivered())[index].text;
  const match = text.match(/\b\d{8}\b/);
  assert.ok(match && text.includes('10 minutes') && !text.includes('APP-'));
  return match[0];
}

// Read only disposable mail and verify the provider and redirect origins
// before navigating. Never put a setup token in assertions or an error.
export async function followSetup(page, mail, type) {
  const link = new URL(mail.text.trim().split(/\s+/).at(-1));
  expect(link.origin).toBe('http://127.0.0.1:58521');
  expect(link.pathname).toBe('/auth/v1/verify');
  expect(link.searchParams.get('type')).toBe(type);
  const redirect = new URL(link.searchParams.get('redirect_to'));
  expect(redirect.origin).toBe('http://127.0.0.1:38521');
  expect(redirect.pathname).toBe('/auth/callback');
  const response = await fetch(link, { redirect: 'manual' });
  expect([302, 303, 307]).toContain(response.status);
  const target = new URL(response.headers.get('location'));
  expect(target.origin).toBe(redirect.origin);
  expect(target.pathname).toBe(redirect.pathname);
  const fragment = new URLSearchParams(target.hash.slice(1));
  expect(fragment.has('access_token')).toBe(true);
  await page.goto(target.href).catch(() => { throw new Error('Local setup navigation failed'); });
  await expect.poll(() => new URL(page.url()).pathname).toBe(type === 'invite' ? '/auth/set-password' : '/auth/reset-password');
  const replay = await fetch(link, { redirect: 'manual' });
  const spent = new URL(replay.headers.get('location'));
  expect(spent.origin).toBe(redirect.origin);
  const spentHash = new URLSearchParams(spent.hash.slice(1));
  expect(spentHash.has('access_token')).toBe(false);
  expect(spentHash.has('error') || spent.searchParams.has('error')).toBe(true);
}
