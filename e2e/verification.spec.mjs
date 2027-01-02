import { test, expect, signIn } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const api = '/api/admissions/public-status';
const date = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
async function application(index, status = 'OFFER_SENT') {
  const db = fixtures();
  const id = fixtureId(index);
  const email = 'applicant-' + index + '@skillarc-fixtures.invalid';
  const reference = 'APP-2026-' + String(9000 + index);
  const row = {
    id, first_name: 'Private', last_name: 'Applicant ' + index, status,
    reference_number: reference, email, program_id: fixtureId(102), institution_id: fixtureId(100),
  };
  await rows(db.from('admissions_applications').insert(row));
  const offer = fixtureId(index + 20);
  await rows(db.from('offer_letters').insert({
    id: offer, application_id: id, term_start: date(30), status: status === 'EXPIRED' ? 'EXPIRED' : 'SENT',
    course_fees: 725, currency: 'INR', rendered_html: '<h1>Private applicant offer</h1>',
  }));
  return { id, reference, email, offer };
}

const saved = ({ id }) => rows(fixtures().from('admissions_applications').select('status').eq('id', id).single());
test('applicant-reference-privacy no lookup by identifier alone and no unverified decision', async ({ request }) => {
  const app = await application(901);
  for (const data of [{ id: app.reference }, { id: app.id }, { email: app.email }, { id: 'Private' }]) {
    const response = await request.get(api, { params: data });
    expect.soft(response.status()).toBe(405);
    expect.soft((await response.json()).application).toBeUndefined();
  }
  const response = await request.post(api, { data: { applicationId: app.id, decision: 'decline', offerLetterId: app.offer } });
  expect.soft(response.status()).toBe(400);
  expect(await saved(app)).toEqual({ status: 'OFFER_SENT' });
});

import { emailCode, messages } from './mail.mjs';

async function post(request, app, purpose = 'track', extra = {}) {
  const body = { reference: app.reference, purpose };
  if (purpose !== 'track') body.offerId = app.offer;
  return request.post(api, { data: { action: 'request', ...body, ...extra } });
}

test('applicant-code-verification indistinguishable requests, bound proof, replay and lockout', async ({ request }) => {
  const app = await application(902);
  const other = await application(903);
  const result = await post(request, app);
  expect(result.status()).toBe(202);
  expect(result.headers()['cache-control']).toContain('no-store');
  const acknowledgement = await result.json();
  const code = await emailCode(app.email);
  for (const reference of ['APP-1900-0000', 'APP-', app.email, app.id, app.reference]) {
    const retry = await post(request, { reference });
    expect(retry.status()).toBe(202);
    expect(await retry.json()).toEqual(acknowledgement);
  }
  const proof = { action: 'verify', code };
  const wrong = await post(request, other, 'track', proof);
  expect(wrong.status()).toBe(403);
  const message = await wrong.json();
  for (const response of [
    await post(request, app, 'decline', proof),
    await post(request, app, 'track', { ...proof, code: '00000000' }),
    await post(request, { reference: 'APP-1900-0000' }, 'track', proof),
  ]) {
    expect(response.status()).toBe(403);
    expect(await response.json()).toEqual(message);
  }
  const parallel = await Promise.all([post(request, app, 'track', proof), post(request, app, 'track', proof)]);
  expect(parallel.map(r => r.status()).sort()).toEqual([200, 403]);
  const success = parallel.find(r => r.ok());
  const { application: record } = await success.json();
  expect(record).toMatchObject({ first_name: 'Private', last_name: 'Applicant 902', status: 'OFFER_SENT',
    offer: { id: app.offer, status: 'SENT', currency: 'INR' } });
  for (const key of ['id', 'email', 'phone', 'passport_number', 'application_data', 'admission_documents'])
    expect(record).not.toHaveProperty(key);
  expect(record.offer).not.toHaveProperty('signature_url');
  expect((await messages(app.email)).length).toBe(1);
  expect(await saved(app)).toEqual({ status: 'OFFER_SENT' });
  expect((await post(request, other)).status()).toBe(202);
  const current = await emailCode(other.email);
  for (let attempt = 0; attempt < 5; attempt++)
    expect((await post(request, other, 'track', { ...proof, code: '00000000' })).status()).toBe(403);
  expect((await post(request, other, 'track', { ...proof, code: current })).status()).toBe(403);
  expect(await saved(other)).toEqual({ status: 'OFFER_SENT' });
});

test('applicant-decline-once email proof selects one offer, concurrent replay denied and expired offers refused', async ({ request }) => {
  const app = await application(904);
  const expired = await application(905, 'EXPIRED');
  const foreign = await application(906);
  for (const candidate of [expired, { ...foreign, offer: app.offer }, app]) {
    expect((await post(request, candidate, 'decline')).status()).toBe(202);
  }
  const proof = { action: 'verify', code: await emailCode(app.email, 'decline') };
  for (const candidate of [expired, { ...app, offer: foreign.offer }])
    expect((await post(request, candidate, 'decline', proof)).status()).toBe(403);
  expect((await post(request, app, 'accept', proof)).status()).toBe(400);
  expect(await saved(app)).toEqual({ status: 'OFFER_SENT' });
  const decide = () => post(request, app, 'decline', proof);
  const responses = await Promise.all([decide(), decide()]);
  expect(responses.map(r => r.status()).sort()).toEqual([200, 403]);
  expect(await saved(app)).toEqual({ status: 'DECLINED' });
  expect(await saved(expired)).toEqual({ status: 'EXPIRED' });
  expect(await saved(foreign)).toEqual({ status: 'OFFER_SENT' });
  const history = await rows(fixtures().from('admission_status_history')
    .select('actor_kind,actor_id,new_status').eq('application_id', app.id));
  expect(history).toEqual([{ actor_kind: 'VERIFIED_APPLICANT', actor_id: null, new_status: 'DECLINED' }]);
  expect(await rows(fixtures().from('offer_letters').select('status,signed_at').eq('id', app.offer).single()))
    .toEqual({ status: 'DECLINED', signed_at: null });
  for (const candidate of [foreign, expired]) expect((await messages(candidate.email)).length).toBe(0);
});

test('applicant-response-boundaries no direct student, administrator or staff status substitute for verified consent', async ({
  page, login, browser,
}) => {
  const direct = await application(907);
  const patch = await application(908);
  const student = await application(909);
  await rows(fixtures().from('admissions_applications').update({ student_id: process.env.WEB_STUDENT, email: 'student@skillarc-fixtures.invalid' }).eq('id', student.id));
  const decide = (tab, candidate) => tab.request.post('/api/admissions/' + candidate.id + '/accept',
    { data: { decision: 'accept', reference: candidate.reference } });
  await login('admin');
  expect.soft((await decide(page, direct)).status()).toBe(403);
  const status = next => page.request.patch('/api/admissions/' + patch.id, { data: { status: next } });
  for (const value of ['OFFER_ACCEPTED', 'ENROLLED', 'DECLINED']) expect.soft((await status(value)).status()).toBe(400);
  const linked = await browser.newPage();
  try {
    await signIn(linked, 'student');
    expect.soft((await decide(linked, student)).status()).toBe(403);
    expect.soft((await decide(linked, direct)).status()).toBe(403);
    const { applications } = await (await linked.request.get('/api/admissions/my')).json();
    expect.soft(applications).toContainEqual({ reference_number: student.reference });
    expect.soft(JSON.stringify(applications ?? [])).not.toContain(direct.reference);
  } finally {
    await linked.close();
  }
  for (const candidate of [direct, patch, student]) expect.soft(await saved(candidate)).toEqual({ status: 'OFFER_SENT' });
});
