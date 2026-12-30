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
