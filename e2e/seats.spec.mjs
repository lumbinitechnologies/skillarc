import { test, expect, signIn } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const institution_id = fixtureId(100);
const program_id = fixtureId(102);
const subject_id = fixtureId(104);
const intake_id = fixtureId(771);
const fee_configuration_id = fixtureId(772);

// One disposable cohort. Two independent campus officers compete for the last
// seat on two real, accepted applications. All state is discarded with the DB.
test('intake-last-seat simultaneous confirmations, retry, withdrawal and existing offers after closure', async ({
  page, login, browser,
}) => {
  const db = fixtures();
  const start = day(-2);
  const end = day(90);
  await rows(db.from('intakes').insert({
    id: intake_id, institution_id, name: 'Synthetic admissions capacity',
    start_date: start, end_date: end, capacity: 1, admissions_open: true,
  }));
  const cohort = () => rows(db.from('intakes').select('confirmed_count,admissions_open')
    .eq('id', intake_id).single());
  await rows(db.from('admission_fee_configurations').insert({
    id: fee_configuration_id, institution_id, program_id, intake_id, amount: 1500, currency: 'INR',
  }));
  const applications = [];
  for (const [i, key] of ['applicant-one', 'applicant-two'].entries()) {
    const email = key + '@skillarc-fixtures.invalid';
    const user = await rows(db.from('users').select('id').eq('email', email).single());
    const id = fixtureId(773 + i);
    await rows(db.from('admissions_applications').insert({
      id, institution_id, program_id, intake_id, fee_configuration_id, email,
      first_name: 'Synthetic', last_name: key, status: 'OFFER_ACCEPTED',
      course_start_date: start, course_end_date: end,
    }));
    const { id: agreement } = await rows(db.from('admission_documents_v2').insert({
      application_id: id, institution_id, document_type: 'AGREEMENT', version: 1,
      rendered_html: '<p>Synthetic signed agreement</p>', status: 'SIGNED', created_by: process.env.WEB_FACULTY,
    }).select('id').single());
    await rows(db.from('offer_letters').insert({ application_id: id, term_start: start, term_end: end,
      status: 'ACCEPTED', course_fees: 1500, signed_at: new Date().toISOString(),
      acceptance_reference: 'SYNTHETIC-SEAT-' + i, agreement_document_id: agreement }));
    applications.push({ id, student: user.id, key });
  }
  expect(await cohort()).toEqual({ confirmed_count: 0, admissions_open: true });
  const data = { program_id, intake_id, section_id: fixtureId(103), trainer_id: process.env.WEB_FACULTY,
    semester: 1, course_start: start, course_end: end,
    units: [{ subject_id, planned_start: start, planned_end: end }],
    timetable: [{ subject_id, slot_id: fixtureId(120) }] };
  const confirm = (tab, app) => tab.request.post('/api/admissions/' + app.id + '/enrolment', { data });
  const linked = (table, app) => rows(db.from(table).select('*').eq('source_application_id', app.id));
  const second = await browser.newPage();
  const otherCampus = await browser.newPage();
  try {
    await login('admin');
    await signIn(second, 'intake-officer');
    await signIn(otherCampus, 'admin-au');
    expect((await confirm(otherCampus, applications[0])).status()).toBe(403);
    expect((await cohort()).confirmed_count).toBe(0);
    const responses = await Promise.all([confirm(page, applications[0]), confirm(second, applications[1])]);
    const codes = responses.map(response => response.status());
    for (const response of responses) {
      if (![201, 409].includes(response.status())) {
        throw new Error('Conversion failed: ' + response.status() + ' ' + String((await response.json()).error).slice(0, 170));
      }
    }
    expect(codes.toSorted()).toEqual([201, 409]);
    const winner = applications[codes.indexOf(201)];
    const waiting = applications[codes.indexOf(409)];
    expect((await responses[codes.indexOf(409)].json()).error).toMatch(/seat/i);
    expect(await cohort()).toEqual({ confirmed_count: 1, admissions_open: true });
    const publicList = () => page.request.get('/api/admissions/public-apply?institution_id=' + institution_id)
      .then(r => r.json()).then(data => data.intakes.map(row => row.id));
    expect(await publicList()).not.toContain(intake_id);
    expect(await linked('enrolments', waiting)).toEqual([]);
    expect(await linked('payment_plans', waiting)).toEqual([]);
    expect(await linked('invoices', waiting)).toEqual([]);
    expect(await rows(db.from('students').select('id').eq('id', waiting.student))).toEqual([]);
    const saved = await rows(db.from('admissions_applications').select('status').eq('id', waiting.id).single());
    expect(saved.status).toBe('OFFER_ACCEPTED');
    expect((await confirm(page, winner)).status()).toBe(200);
    expect(await linked('enrolments', winner)).toHaveLength(1);
    expect(await linked('payment_plans', winner)).toHaveLength(1);
    expect(await linked('invoices', winner)).toHaveLength(3);
    expect((await cohort()).confirmed_count).toBe(1);
    await page.goto('/dashboard/institution-admin/intakes');
    await page.getByRole('button', { name: 'Close admissions for Synthetic admissions capacity' }).click();
    await expect(page.getByRole('button', { name: 'Open admissions for Synthetic admissions capacity' })).toBeVisible();
    await rows(db.from('enrolments').update({ status: 'WITHDRAWN' }).eq('source_application_id', winner.id));
    expect(await cohort()).toEqual({ confirmed_count: 0, admissions_open: false });
    expect(await publicList()).not.toContain(intake_id);
    expect((await confirm(second, waiting)).status()).toBe(201);
    expect(await cohort()).toEqual({ confirmed_count: 1, admissions_open: false });
    const [enrolment] = await linked('enrolments', waiting);
    const units = db.from('enrolment_units');
    expect(await rows(units.select('subject_id,status').eq('enrolment_id', enrolment.id)))
      .toEqual([{ subject_id, status: 'ACTIVE' }]);
    const portal = await browser.newPage();
    try {
      const course = '/dashboard/student/subjects/' + subject_id;
      await signIn(portal, waiting.key, course);
      await expect(portal).toHaveURL(course);
      await expect(portal.getByText(/Data structures and practical problem solving/).first()).toBeVisible();
      await rows(db.from('enrolment_units').update({ planned_start: day(7) }).eq('enrolment_id', enrolment.id));
      await portal.reload();
      await expect(portal).toHaveURL('/dashboard/student/subjects');
      await expect(portal.getByText(/Data structures and practical problem solving/)).toHaveCount(0);
      await rows(db.from('enrolment_units').update({ planned_start: start }).eq('enrolment_id', enrolment.id));
    } finally {
      await portal.close();
    }
  } finally {
    await second.close();
    await otherCampus.close();
  }
});
