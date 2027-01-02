import { test, expect, signIn } from './roles.mjs';
import { accounts } from './accounts.mjs';
import { fixtures, rows } from './local.mjs';
import { emailCode, followSetup, messages } from './mail.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const api = '/api/admissions';
const desk = '/dashboard/institution-admin/admissions';
const campus = fixtureId(100);
const program = fixtureId(102);
const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const email = name => accounts.find(item => item.name === name).email;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQD1oKAAGSAQ8ddi+MAAAAAElFTkSuQmCC';
const saved = id => rows(fixtures().from('admissions_applications')
  .select('id,status,reference_number,student_id').eq('id', id).single());
const act = (admin, id, status) => admin.request.patch(api + '/' + id, { data: { status } });
const issue = (admin, id) => admin.request.post(api + '/' + id + '/offer');

async function configure(admin, id) {
  const intake = fixtureId(id);
  const start = day(-1);
  const end = day(90);
  await rows(fixtures().from('intakes').insert({
    id: intake, institution_id: campus, name: 'Synthetic applicants ' + id,
    start_date: start, end_date: end, capacity: 3, admissions_open: true,
  }));
  const configure = data => admin.request.post(api + '/configuration', { data });
  const setup = { type: 'fee', program_id: program, intake_id: intake, amount: 937, currency: 'INR' };
  expect((await configure({ ...setup, program_id: fixtureId(202) })).status()).toBe(400);
  const result = await configure(setup);
  expect(result.status()).toBe(201);
  const { fee } = await result.json();
  expect(fee).toMatchObject({ currency: 'INR', amount: 937, is_active: true, institution_id: campus });
  for (const type of ['OFFER', 'AGREEMENT']) {
    const template = { type: 'template', document_type: type, name: 'Campus ' + type,
      body: '<h1>' + type + ' for {{student_name}}</h1><p>{{qualification}} — {{fee_currency}} {{fee_amount}}</p>',
      merge_fields: ['student_name', 'qualification', 'fee_currency', 'fee_amount'] };
    expect((await configure({ ...template, merge_fields: ['unknown'] })).status()).toBe(400);
    expect((await configure(template)).status()).toBe(201);
  }
  return { institution_id: campus, program_id: program, intake_id: intake, fee_configuration_id: fee.id };
}

async function apply(request, settings, name) {
  const fields = { ...settings, first_name: 'Synthetic', last_name: name, email: name + '@skillarc-fixtures.invalid',
    documents: [{ name: 'Identification', file_name: name + '.png', document_type: 'ID_DOCUMENT',
      file_url: 'data:image/png;base64,' + png }] };
  const response = await request.post(api + '/public-apply', { data: fields });
  expect(response.status()).toBe(201);
  const { referenceCode, applicationId } = await response.json();
  const record = await saved(applicationId);
  expect(record).toMatchObject({ status: 'APPLIED', reference_number: referenceCode });
  return { ...record, email: fields.email };
}

async function sendOffer(admin, app) {
  expect((await issue(admin, app.id)).status()).toBe(409);
  for (const state of ['UNDER_REVIEW', 'APPROVED']) expect((await act(admin, app.id, state)).status()).toBe(200);
  const result = await issue(admin, app.id);
  expect(result.status()).toBe(201);
  const { offer, agreement } = await result.json();
  expect(offer).toMatchObject({ status: 'SENT', course_fees: 937, currency: 'INR' });
  expect(agreement.rendered_html).toContain('AGREEMENT for Synthetic');
  expect((await issue(admin, app.id)).status()).toBe(409);
  expect(await saved(app.id)).toMatchObject({ status: 'OFFER_SENT' });
  return offer;
}

async function track(page, app) {
  await page.getByRole('button', { name: 'Track Application' }).click();
  await page.getByLabel('Verification code').fill(await emailCode(app.email));
  await page.getByRole('button', { name: 'View application' }).click();
  await expect(page.getByText('OFFER_SENT', { exact: true })).toBeVisible();
  await expect(page.frameLocator('iframe[title="Letter of offer"]').getByRole('heading'))
    .toContainText('OFFER for Synthetic');
  await expect(page.frameLocator('iframe[title="Student agreement"]').getByRole('heading'))
    .toContainText('AGREEMENT for Synthetic');
  await expect(page.getByText(/INR 937/).first()).toBeVisible();
}

test('institution-admin-admissions-decision review private files, approve or reject in scope and refuse out-of-order changes', async ({
  page, login, browser, request,
}) => {
  await login('admin');
  const settings = await configure(page, 941);
  const pass = await apply(request, settings, 'admit');
  const fail = await apply(request, settings, 'reject');
  const foreign = await browser.newPage();
  try {
    await signIn(foreign, 'admin-au');
    expect((await act(foreign, pass.id, 'UNDER_REVIEW')).status()).toBe(403);
    expect((await act(foreign, fail.id, 'REJECTED')).status()).toBe(403);
    expect((await issue(foreign, pass.id)).status()).toBe(403);
    for (const app of [pass, fail]) expect(await saved(app.id)).toMatchObject({ status: 'APPLIED' });
  } finally {
    await foreign.close();
  }
  await page.goto(desk);
  const row = app => page.getByRole('row').filter({ hasText: app.email });
  await row(pass).getByRole('button', { name: 'View Details' }).click();
  const download = page.getByRole('link', { name: /Download Identification/ });
  const url = await download.getAttribute('href');
  const file = await page.request.get(url);
  expect(file.status()).toBe(200);
  expect((await file.body()).equals(Buffer.from(png, 'base64'))).toBe(true);
  expect((await page.request.get(url.replace(pass.id, fail.id))).status()).toBe(404);
  await page.getByRole('button', { name: 'Start Academic Review' }).click();
  const approve = page.getByRole('button', { name: 'Approve Academic Assessment' });
  await expect(approve).toBeVisible();
  await expect(page.getByRole('button', { name: /Issue Formal/ })).toHaveCount(0);
  await approve.click();
  await page.getByRole('button', { name: /Issue Formal Offer Letter/ }).click();
  await expect(page.getByText('Letter of Offer & Student Enrolment Agreement')).toBeVisible();
  await expect(page.getByText('INR 937')).toBeVisible();
  await expect(page.getByRole('button', { name: /Mark .*Accepted/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await row(fail).getByRole('button', { name: 'Start Review' }).click();
  const reject = row(fail).getByRole('button', { name: 'Reject', exact: true });
  page.once('dialog', dialog => dialog.dismiss());
  await reject.click();
  expect(await saved(fail.id)).toMatchObject({ status: 'UNDER_REVIEW' });
  page.once('dialog', dialog => dialog.accept());
  await reject.click();
  await expect(row(fail)).toContainText('REJECTED');
  await page.reload();
  await expect(row(pass)).toContainText('OFFER SENT');
  await expect(row(fail)).toContainText('REJECTED');
  expect((await act(page, fail.id, 'APPROVED')).status()).toBe(409);
  expect((await issue(page, fail.id)).status()).toBe(409);
  expect(await saved(fail.id)).toMatchObject({ status: 'REJECTED' });
  const history = await (await page.request.get(api + '/' + pass.id)).json();
  expect(history.history.map(row => row.new_status)).toEqual(['OFFER_SENT','APPROVED','UNDER_REVIEW','APPLIED']);
  expect(history.history.at(-1)).toMatchObject({ actor_kind: 'PUBLIC_APPLICATION', actor_id: null });
  expect(history.history.slice(0, 3).every(row => row.actor_id && row.actor_kind === 'ACCOUNT')).toBe(true);
});

test('student-admissions recover only own reference and verify a linked application before reading the offer', async ({
  page, login, browser,
}) => {
  await login('admin');
  const settings = await configure(page, 942);
  const create = async (name, student_id) => {
    const result = await page.request.post(api, { data: { ...settings, student_id, email: email(name),
      first_name: 'Synthetic', last_name: name } });
    expect(result.status()).toBe(201);
    return (await result.json()).application;
  };
  const app = await create('student', process.env.WEB_STUDENT);
  const other = await create('junior', process.env.WEB_JUNIOR);
  await sendOffer(page, app);
  const student = await browser.newPage();
  const sibling = await browser.newPage();
  try {
    await signIn(student, 'student', '/dashboard/student/admissions');
    await signIn(sibling, 'junior', '/dashboard/student/admissions');
    const mine = async tab => (await (await tab.request.get(api + '/my')).json()).applications;
    const own = await mine(student);
    expect(own).toContainEqual({ reference_number: app.reference_number });
    expect(own.some(row => row.reference_number === other.reference_number)).toBe(false);
    expect(await mine(sibling)).toContainEqual({ reference_number: other.reference_number });
    expect((await mine(sibling)).some(row => row.reference_number === app.reference_number)).toBe(false);
    await expect(student.getByLabel('Application reference')).toHaveValue(app.reference_number);
    await expect(student.getByText('OFFER_SENT', { exact: true })).toHaveCount(0);
    await track(student, app);
    await expect(sibling.getByText('OFFER_SENT', { exact: true })).toHaveCount(0);
    await expect(sibling.getByLabel('Application reference')).toHaveValue(other.reference_number);
    await student.getByRole('button', { name: 'Email code to decline' }).click();
    const code = await emailCode(app.email, 'decline');
    await student.getByLabel('Verification code').fill(code);
    await student.getByRole('button', { name: 'Confirm decline' }).click();
    await expect(student.getByText(/Offer declined. Receipt/)).toBeVisible();
    expect((await saved(app.id)).status).toBe('DECLINED');
    expect((await saved(other.id)).status).toBe('APPLIED');
    await student.reload();
    await expect(student.getByRole('button', { name: 'Track Application' })).toBeVisible();
    await expect(student.getByText(/Offer declined. Receipt/)).toHaveCount(0);
  } finally {
    await student.close();
    await sibling.close();
  }
});

test('visitor-offer-acceptance review, sign and confirm once, then enrol separately and verify portal access', async ({
  page, login, browser, request,
}) => {
  await login('admin');
  const settings = await configure(page, 943);
  const app = await apply(request, settings, 'offer-holder');
  const offer = await sendOffer(page, app);
  const visitor = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const db = fixtures();
  const seats = () => rows(db.from('intakes').select('confirmed_count').eq('id', settings.intake_id).single());
  const documents = () => rows(db.from('admission_documents').select('student_id').eq('application_id', app.id));
  const linked = table => rows(db.from(table).select('id').eq('source_application_id', app.id));
  try {
    await visitor.goto('/apply/status');
    await visitor.getByLabel('Application reference').fill(app.reference_number);
    await track(visitor, app);
    await expect(visitor.getByText(/Acceptance does not reserve a seat/)).toBeVisible();
    const accept = visitor.getByRole('button', { name: 'Email code to accept' });
    await expect(accept).toBeDisabled();
    await visitor.getByRole('button', { name: 'Type Name' }).click();
    await visitor.getByLabel('Full legal name').fill('Synthetic offer-holder');
    await expect(accept).toBeDisabled();
    await visitor.getByRole('checkbox', { name: /Confirm the offer/ }).check();
    await accept.click();
    const code = await emailCode(app.email, 'accept');
    const decision = { action: 'verify', reference: app.reference_number, purpose: 'accept', offerId: offer.id,
      agreed: true, signature: 'data:image/png;base64,' + png, code };
    const decide = data => request.post(api + '/public-status', { data });
    for (const invalid of [{ agreed: false }, { signature: 'invalid' }, { signature: 'data:image/png;base64,dGVzdA==' }])
      expect((await decide({ ...decision, ...invalid })).status()).toBe(400);
    expect((await decide({ ...decision, offerId: fixtureId(999) })).status()).toBe(403);
    expect((await saved(app.id)).status).toBe('OFFER_SENT');
    await visitor.getByLabel('Verification code').fill(code);
    await visitor.getByRole('button', { name: 'Confirm acceptance' }).click();
    await expect(visitor.getByText(/Offer accepted. Receipt ACC-/)).toBeVisible();
    await expect(accept).toHaveCount(0);
    expect((await decide(decision)).status()).toBe(403);
    expect((await saved(app.id)).status).toBe('OFFER_ACCEPTED');
    expect(await seats()).toEqual({ confirmed_count: 0 });
    expect(await linked('enrolments')).toEqual([]);
    expect(await linked('payment_plans')).toEqual([]);
    const actual = await rows(db.from('offer_letters').select('status,signed_at,signature_url,acceptance_reference').eq('id', offer.id).single());
    expect(actual.status).toBe('ACCEPTED');
    expect(await rows(db.from('admission_documents_v2').select('status,document_type').eq('application_id', app.id)))
      .toEqual([{ status: 'SIGNED', document_type: 'AGREEMENT' }]);
    expect(Boolean(actual.signed_at && actual.signature_url?.startsWith('data:image/png;base64,'))).toBe(true);
    await expect(visitor.getByText(/Offer accepted. Receipt/)).toContainText(actual.acceptance_reference);
    const verified = await rows(db.from('admission_status_history').select('actor_kind,actor_id')
      .eq('application_id', app.id).eq('new_status', 'OFFER_ACCEPTED'));
    expect(verified).toEqual([{ actor_kind: 'VERIFIED_APPLICANT', actor_id: null }]);
    await visitor.getByRole('button', { name: 'Close application' }).click();
    await expect(visitor.getByLabel('Application reference')).toHaveValue('');
    await expect(visitor.getByText(/Synthetic offer-holder/)).toHaveCount(0);
    await expect(visitor.locator('iframe[title="Student agreement"]')).toHaveCount(0);
    const start = day(-1);
    const end = day(90);
    const subject = fixtureId(104);
    const data = { program_id: program, intake_id: settings.intake_id, section_id: fixtureId(103),
      trainer_id: process.env.WEB_FACULTY, semester: 1, course_start: start, course_end: end,
      units: [{ subject_id: subject, planned_start: start, planned_end: end }],
      timetable: [{ subject_id: subject, slot_id: fixtureId(120) }] };
    const result = await page.request.post(api + '/' + app.id + '/enrolment', { data });
    expect(result.status()).toBe(201);
    const holder = await rows(db.from('users').select('id').eq('email', app.email).single());
    expect(await saved(app.id)).toMatchObject({ status: 'ENROLLED', student_id: holder.id });
    expect(await seats()).toEqual({ confirmed_count: 1 });
    expect(await documents()).toEqual([{ student_id: holder.id }]);
    expect(await linked('enrolments')).toHaveLength(1);
    const invoices = await rows(db.from('invoices').select('amount_due').eq('source_application_id', app.id));
    expect(invoices).toHaveLength(3);
    expect(invoices.reduce((total, row) => total + Math.round(row.amount_due * 100), 0)).toBe(93700);
    await signIn(visitor, 'offer-holder', '/dashboard/student/subjects/' + subject);
    await expect(visitor.getByText(/Data structures and practical problem solving/).first()).toBeVisible();
  } finally {
    await visitor.close();
  }
});

test('admissions-disabled disabled feature protects public submissions, staff reads, mutations and student references', async ({
  page, login, request, browser,
}) => {
  const db = fixtures();
  await login('admin');
  const setup = await configure(page, 944);
  const app = await apply(request, setup, 'paused-tracker');
  const offered = await apply(request, setup, 'paused-offer');
  const offer = await sendOffer(page, offered);
  const proof = { reference: offered.reference_number, purpose: 'accept', offerId: offer.id };
  const status = data => request.post(api + '/public-status', { data: { ...proof, ...data } });
  expect((await status({ action: 'request' })).status()).toBe(202);
  const code = await emailCode(offered.email, 'accept');
  const decision = { action: 'verify', code, agreed: true, signature: 'data:image/png;base64,' + png };
  const offerState = () => rows(db.from('offer_letters')
    .select('status,signed_at,signature_url,acceptance_reference').eq('id', offer.id).single());
  const beforeOffer = await offerState();
  const org = fixtureId(1);
  const flags = await rows(db.from('organizations').select('features').eq('id', org).single());
  const student = await browser.newPage();
  await signIn(student, 'student');
  try {
    await rows(db.from('organizations').update({
      features: flags.features.filter(feature => feature !== 'admissions_workflow'),
    }).eq('id', org));
    expect.soft((await page.request.get(api)).status()).toBe(403);
    expect.soft((await page.request.get(api + '/configuration')).status()).toBe(403);
    expect.soft((await act(page, app.id, 'UNDER_REVIEW')).status()).toBe(403);
    expect.soft((await status(decision)).status()).toBe(403);
    expect.soft((await student.request.get(api + '/my')).status()).toBe(403);
    expect.soft((await request.get(api + '/public-apply?institution_id=' + campus)).status()).toBe(404);
    const result = await request.post(api + '/public-apply', { data: {
      ...setup, first_name: 'Unavailable', last_name: 'Applicant', email: 'paused-new@skillarc-fixtures.invalid',
    } });
    expect.soft(result.status()).toBe(403);
    expect.soft(await rows(db.from('admissions_applications').select('id')
      .eq('email', 'paused-new@skillarc-fixtures.invalid'))).toEqual([]);
    const ask = await request.post(api + '/public-status', { data: {
      reference: app.reference_number, action: 'request', purpose: 'track',
    } });
    expect(ask.status()).toBe(202);
    await page.goto(desk);
    await student.goto('/dashboard/student/admissions');
    await expect.soft(page.getByText('Admissions is unavailable for this institution.')).toBeVisible({ timeout: 3000 });
    await expect.soft(student.getByText('Admissions is unavailable for this institution.')).toBeVisible({ timeout: 3000 });
    expect.soft((await messages(app.email)).length).toBe(0);
    expect.soft(await saved(app.id)).toMatchObject({ status: 'APPLIED' });
    expect.soft(await saved(offered.id)).toMatchObject({ status: 'OFFER_SENT' });
    expect.soft(await offerState()).toEqual(beforeOffer);
  } finally {
    await rows(db.from('organizations').update(flags).eq('id', org));
    await student.close();
  }
  expect((await page.request.get(api)).status()).toBe(200);
  expect((await status(decision)).status()).toBe(200);
  expect((await saved(offered.id)).status).toBe('OFFER_ACCEPTED');
  expect(await offerState()).toMatchObject({ status: 'ACCEPTED' });
});

test('admission-existing-role a confirmed application cannot replace staff responsibilities with a student record', async ({
  page, login,
}) => {
  await login('admin');
  const settings = await configure(page, 945);
  const db = fixtures();
  const person = await rows(db.from('users').select('id,email,role').eq('email', email('intake-officer')).single());
  const start = day(-1);
  const end = day(90);
  const app = await rows(db.from('admissions_applications').insert({
    ...settings, email: person.email, first_name: 'Synthetic', last_name: 'Staff',
    status: 'OFFER_ACCEPTED', course_start_date: start, course_end_date: end,
  }).select('id').single());
  await rows(db.from('offer_letters').insert({ application_id: app.id, term_start: start,
    status: 'ACCEPTED', course_fees: 937, currency: 'INR' }));
  const subject = fixtureId(104);
  const data = { ...settings, section_id: fixtureId(103), trainer_id: process.env.WEB_FACULTY,
    semester: 1, course_start: start, course_end: end,
    units: [{ subject_id: subject, planned_start: start, planned_end: end }],
    timetable: [{ subject_id: subject, slot_id: fixtureId(120) }] };
  const result = await page.request.post(api + '/' + app.id + '/enrolment', { data });
  expect.soft(result.status()).toBe(409);
  expect.soft((await saved(app.id)).status).toBe('OFFER_ACCEPTED');
  expect.soft(await rows(db.from('students').select('id').eq('id', person.id))).toEqual([]);
  expect.soft(await rows(db.from('users').select('id,email,role').eq('id', person.id).single())).toEqual(person);
  for (const table of ['enrolments', 'invoices', 'payment_plans']) {
    expect.soft(await rows(db.from(table).select('id').eq('source_application_id', app.id))).toEqual([]);
  }
});

test('admissions-new-portal create one matching Auth identity for a new enrolment and revoke access during a session', async ({
  page, login, request, browser,
}) => {
  await login('admin');
  const db = fixtures();
  const settings = await configure(page, 952);
  const app = await apply(request, settings, 'first-portal');
  expect((await rows(db.from('users').select('id').eq('email',app.email)))).toEqual([]);
  const offer = await sendOffer(page, app);
  const proof = { reference: app.reference_number, purpose: 'accept', offerId: offer.id };
  const action = data => request.post(api + '/public-status', { data: { ...proof, ...data } });
  expect((await action({ action: 'request' })).ok()).toBe(true);
  const receipt = await action({ action: 'verify', agreed: true, signature: 'data:image/png;base64,' + png,
    code: await emailCode(app.email, 'accept') });
  expect(receipt.ok()).toBe(true);
  const subject = fixtureId(104);
  const data = { program_id: program, intake_id: settings.intake_id, section_id: fixtureId(103),
    trainer_id: process.env.WEB_FACULTY, semester: 1, course_start: day(-1), course_end: day(90),
    units: [{ subject_id: subject, planned_start: day(-1), planned_end: day(90) }],
    timetable: [{ subject_id: subject, slot_id: fixtureId(120) }] };
  expect((await page.request.post(api + '/' + app.id + '/enrolment', { data })).status()).toBe(201);
  const { student_id: learner } = await saved(app.id);
  const placement = () => rows(db.from('students').select('id,program_id,section_id,intake_id').eq('id',learner).single());
  const initial = await placement();
  expect(initial).toMatchObject({ id: learner, section_id: fixtureId(103), program_id: program, intake_id: settings.intake_id });
  const portal = '/api/students/' + learner + '/portal-access';
  const state = async () => (await (await page.request.get(portal)).json()).access;
  const change = (actor, action) => actor.request.post(portal, { data: { action } });
  expect(await state()).toBeNull();
  const tab = await browser.newPage();
  const other = await browser.newPage();
  try {
    await signIn(other, 'admin-au');
    expect((await change(other, 'invite')).ok()).toBe(false);
    expect(await state()).toBeNull();
    const delivery = await change(page, 'invite');
    expect(delivery.status()).toBe(200);
    expect(await state()).toMatchObject({ status: 'INVITED', auth_user_id: learner });
    const profile = await db.auth.admin.getUserById(learner);
    expect(profile.data.user?.email === app.email).toBe(true);
    const setup = (await messages(app.email)).filter(mail => mail.subject.startsWith('Invitation:'));
    expect(setup).toHaveLength(1);
    await followSetup(tab, setup[0], 'recovery');
    await tab.getByPlaceholder('Enter a new password', { exact: true }).fill(process.env.WEB_TEST_PASSWORD);
    await tab.getByPlaceholder('Re-enter your new password').fill(process.env.WEB_TEST_PASSWORD);
    await tab.getByRole('button', { name: 'Update password' }).click();
    await expect(tab).toHaveURL('/dashboard/student');
    await tab.goto('/dashboard/student/subjects/' + subject);
    await expect(tab.getByText(/Data structures and practical problem solving/).first()).toBeVisible();
    expect(await state()).toMatchObject({ status: 'ACTIVE', auth_user_id: learner });
    expect((await change(other, 'deactivate')).ok()).toBe(false);
    expect(await state()).toMatchObject({ status: 'ACTIVE' });
    expect((await change(page, 'deactivate')).ok()).toBe(true);
    expect(await state()).toMatchObject({ status: 'DEACTIVATED' });
    await tab.reload();
    await expect(tab).toHaveURL('/auth/inactive');
    expect((await tab.request.get('/api/students')).status()).toBe(403);
    expect((await change(page, 'invite')).ok()).toBe(true);
    expect(await state()).toMatchObject({ status: 'INVITED', auth_user_id: learner });
    expect(await placement()).toEqual(initial);
    // The first invitation's consumed proof and the existing session must not
    // reactivate the account while a new invitation is pending.
    const oldLink = new URL(setup[0].text.trim().split(/\s+/).at(-1));
    const oldRedirect = new URL(oldLink.searchParams.get('redirect_to'));
    const oldCode = oldRedirect.searchParams.get('portal_setup');
    expect(oldCode).toBeTruthy();
    expect((await tab.request.post('/api/students/portal-setup', { data: { code: oldCode } })).status()).toBe(400);
    expect((await tab.request.get('/api/students')).status()).toBe(403);
    expect(await state()).toMatchObject({ status: 'INVITED' });
    expect((await rows(db.from('users').select('is_active').eq('id', learner).single())).is_active).toBe(false);
    const resent = (await messages(app.email)).filter(mail => mail.subject.startsWith('Invitation:'));
    expect(resent).toHaveLength(2);
    await followSetup(tab, resent[1], 'recovery');
    expect(await state()).toMatchObject({ status: 'ACTIVE', auth_user_id: learner });
    expect((await rows(db.from('users').select('is_active').eq('id', learner).single())).is_active).toBe(true);
    await tab.getByPlaceholder('Enter a new password', { exact: true }).fill(process.env.WEB_TEST_PASSWORD);
    await tab.getByPlaceholder('Re-enter your new password').fill(process.env.WEB_TEST_PASSWORD);
    await tab.getByRole('button', { name: 'Update password' }).click();
    await expect(tab.getByRole('alert').filter({ hasText: /new password should be different from the old password/i })).toBeVisible();
    const replacementPassword = `${process.env.WEB_TEST_PASSWORD}-reinvited`;
    await tab.getByPlaceholder('Enter a new password', { exact: true }).fill(replacementPassword);
    await tab.getByPlaceholder('Re-enter your new password').fill(replacementPassword);
    await tab.getByRole('button', { name: 'Update password' }).click();
    await expect(tab).toHaveURL('/dashboard/student');
    await tab.goto('/dashboard/student/subjects/' + subject);
    await expect(tab.getByText(/Data structures and practical problem solving/).first()).toBeVisible();
    const receipts = await rows(db.from('audit_logs').select('action').eq('entity_id',learner));
    expect(receipts.map(row => row.action)).toEqual(expect.arrayContaining([
      'STUDENT_PORTAL_INVITED', 'STUDENT_PORTAL_ACTIVATED', 'STUDENT_PORTAL_DEACTIVATED', 'STUDENT_PORTAL_INVITE_RESENT',
    ]));
  } finally {
    await Promise.all([tab.close(), other.close()]);
  }
});

test('admissions-accepted-terms sign the exact private agreement and renew changed dates and fees', async ({ page, login, request }) => {
  await login('admin');
  const settings = await configure(page, 946);
  const applicant = await apply(request, settings, 'verified-replacement');
  for (const status of ['UNDER_REVIEW', 'APPROVED']) {
    expect((await act(page, applicant.id, status)).status()).toBe(200);
  }
  const agreementEndpoint = `${api}/${applicant.id}/agreement`;
  const offerEndpoint = `${api}/${applicant.id}/offer`;
  const pdf = Buffer.from('%PDF-1.4\n% Synthetic agreement for browser checks\n%%EOF\n');
  const uploaded = await page.request.post(agreementEndpoint, {
    multipart: { file: { name: 'agreement.pdf', mimeType: 'application/pdf', buffer: pdf } },
  });
  expect(uploaded.status()).toBe(201);
  const { agreement: original } = await uploaded.json();
  const issued = await page.request.post(offerEndpoint, { data: { agreementId: original.id } });
  expect(issued.status()).toBe(201);
  const { offer } = await issued.json();
  expect(offer).toMatchObject({ agreement_document_id: original.id, course_fees: 937, currency: 'INR' });
  const tracker = data => request.post(api + '/public-status', { data: { reference: applicant.reference_number, ...data } });
  expect((await tracker({ action: 'request', purpose: 'track' })).status()).toBe(202);
  const viewed = await tracker({ action: 'verify', purpose: 'track', code: await emailCode(applicant.email) });
  expect(viewed.status()).toBe(200);
  const trackedOffer = (await viewed.json()).application.offer;
  expect(trackedOffer).not.toHaveProperty('agreement_file');
  const authorizedPdf = await request.get(trackedOffer.agreement_download);
  expect(authorizedPdf.status()).toBe(200);
  expect((await authorizedPdf.body()).equals(pdf)).toBe(true);
  async function acceptance(offerId, delivery = 0) {
    expect((await tracker({ action: 'request', purpose: 'accept', offerId })).status()).toBe(202);
    return { action: 'verify', purpose: 'accept', offerId,
      code: await emailCode(applicant.email, 'accept', delivery), agreed: true, signature: 'data:image/png;base64,' + png };
  }
  const firstDecision = await acceptance(offer.id);
  expect((await tracker(firstDecision)).status()).toBe(200);

  const secondUpload = await page.request.post(agreementEndpoint, {
    data: { rendered_html: '<h1>Replacement terms</h1><p>Synthetic replacement agreement.</p>' },
  });
  expect(secondUpload.status()).toBe(201);
  const { agreement: replacement } = await secondUpload.json();
  expect(replacement.version).toBe(original.version + 1);
  const fee = await page.request.post(api + '/configuration', { data: {
    type: 'fee', program_id: program, intake_id: settings.intake_id, amount: 964, currency: 'INR',
  } });
  expect(fee.status()).toBe(201);
  const feeId = (await fee.json()).fee.id;
  const revised = { expected_offer_id: offer.id, fee_configuration_id: feeId,
    course_start_date: day(0), course_end_date: day(80) };
  const subject = fixtureId(104);
  const conversion = data => page.request.post(`${api}/${applicant.id}/enrolment`, { data });
  const enrolment = { ...settings, section_id: fixtureId(103), trainer_id: process.env.WEB_FACULTY,
    semester: 1, course_start: revised.course_start_date, course_end: revised.course_end_date,
    units: [{ subject_id: subject, planned_start: revised.course_start_date, planned_end: revised.course_end_date }],
    timetable: [{ subject_id: subject, slot_id: fixtureId(120) }] };
  expect((await conversion(enrolment)).status()).toBe(409);
  const db = fixtures();
  expect(await rows(db.from('invoices').select('id').eq('source_application_id', applicant.id))).toEqual([]);
  const renewal = await page.request.post(offerEndpoint, { data: { agreementId: replacement.id, renewal: revised } });
  expect(renewal.status()).toBe(201);
  const { offer: next } = await renewal.json();
  expect(next).toMatchObject({ version: offer.version + 1, status: 'SENT', course_fees: 964, agreement_document_id: replacement.id });
  expect((await conversion(enrolment)).status()).toBe(400);
  expect((await tracker(firstDecision)).status()).toBe(403);
  expect((await tracker(await acceptance(next.id, 1))).status()).toBe(200);
  expect(await rows(db.from('admission_documents_v2').select('id,version,status')
    .eq('application_id', applicant.id).order('version'))).toEqual([
    { id: original.id, version: original.version, status: 'SIGNED' },
    { id: replacement.id, version: replacement.version, status: 'SIGNED' },
  ]);
  expect((await conversion(enrolment)).status()).toBe(201);
  expect(await rows(db.from('payment_plans').select('total_amount,currency').eq('source_application_id', applicant.id)))
    .toEqual([{ total_amount: 964, currency: 'INR' }]);
});
