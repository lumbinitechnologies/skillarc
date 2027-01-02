import { test, expect, signIn } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

test('admissions-audited-reentry same learner offers serialize, withdrawal permits audited re-entry, and retry does not duplicate obligations', async ({ page, login, browser }) => {
  const db = fixtures();
  const institution_id = fixtureId(100), program_id = fixtureId(102), section_id = fixtureId(103);
  const subject_id = fixtureId(104), intake_id = fixtureId(1800), fee_configuration_id = fixtureId(1801);
  const start = day(-2), end = day(60);
  const student = { id:fixtureId(1805) };
  const campus = await rows(db.from('institutions').select('organization_id').eq('id',institution_id).single());
  await rows(db.from('users').insert({ id:student.id, institution_id, organization_id:campus.organization_id, role:'STUDENT', is_active:true, email:'reentry-learner@skillarc-fixtures.invalid' }));
  await rows(db.from('intakes').insert({ id:intake_id, institution_id, name:'Synthetic re-entry', start_date:start, end_date:end, capacity:2 }));
  await rows(db.from('admission_fee_configurations').insert({ id:fee_configuration_id, institution_id, program_id, intake_id, amount:1500, currency:'INR' }));
  const apps = [fixtureId(1802),fixtureId(1803)];
  for (const id of apps) {
    await rows(db.from('admissions_applications').insert({ id, institution_id, program_id, intake_id, fee_configuration_id,
      email:'reentry-learner@skillarc-fixtures.invalid', first_name:'Synthetic', last_name:'Learner', status:'OFFER_ACCEPTED', course_start_date:start, course_end_date:end }));
    const { id: agreement } = await rows(db.from('admission_documents_v2').insert({
      application_id: id, institution_id, document_type: 'AGREEMENT', version: 1,
      rendered_html: '<p>Synthetic signed agreement</p>', status: 'SIGNED', created_by: process.env.WEB_FACULTY,
    }).select('id').single());
    await rows(db.from('offer_letters').insert({ application_id: id, term_start: start, term_end: end,
      status: 'ACCEPTED', course_fees: 1500, currency: 'INR', signed_at: new Date().toISOString(),
      acceptance_reference: 'SYNTHETIC-REENTRY-' + id, agreement_document_id: agreement }));
  }
  const data = { program_id, intake_id, section_id, trainer_id:process.env.WEB_FACULTY, semester:1,
    course_start:start, course_end:end, units:[{ subject_id, planned_start:start, planned_end:end }],
    timetable:[{ subject_id, slot_id:fixtureId(120) }] };
  const confirm = (tab,id) => tab.request.post(`/api/admissions/${id}/enrolment`, { data });
  const linked = (table,id) => rows(db.from(table).select('*').eq('source_application_id',id));
  const second = await browser.newPage();
  try {
    await login('admin');
    await signIn(second,'intake-officer');
    const result = await Promise.all(apps.map((id,i) => confirm(i ? second : page,id)));
    expect(result.map(r => r.status()).toSorted()).toEqual([201,409]);
    const winner = apps[result.findIndex(r => r.status() === 201)];
    const waiting = apps[result.findIndex(r => r.status() === 409)];
    expect(await linked('enrolments',waiting)).toHaveLength(0);
    expect(await linked('payment_plans',waiting)).toHaveLength(0);
    expect(await linked('invoices',waiting)).toHaveLength(0);
    expect((await rows(db.from('intakes').select('confirmed_count').eq('id',intake_id).single())).confirmed_count).toBe(1);
    const [enrolment] = await linked('enrolments',winner);
    await rows(db.from('intakes').update({ admissions_open:false }).eq('id',intake_id));
    const [withdrawal, racedConversion] = await Promise.all([
      page.request.post(`/api/students/${student.id}/placement`, { data:{
        request_id:fixtureId(1804), revision:0, section_id, enrolment_id:enrolment.id,
        action:'WITHDRAW', confirmed:true, reason:'Synthetic withdrawal',
      }}),
      confirm(second,waiting),
    ]);
    expect(withdrawal.status()).toBe(200);
    expect([201,409]).toContain(racedConversion.status());
    if (racedConversion.status() === 409) expect((await confirm(second,waiting)).status()).toBe(201);
    expect((await confirm(second,waiting)).status()).toBe(200);
    expect(await linked('enrolments',winner)).toHaveLength(1);
    expect(await linked('invoices',winner)).toHaveLength(3);
    expect(await linked('invoices',waiting)).toHaveLength(3);
    const placement = await rows(db.from('students').select('withdrawn_on,placement_revision,section_id').eq('id',student.id).single());
    expect(placement).toMatchObject({ withdrawn_on:null, placement_revision:2, section_id });
    const history = await rows(db.from('student_placement_events').select('action,reason,actor_id,effective_on').eq('student_id',student.id).order('revision'));
    expect(history.map(event => event.action)).toEqual(['WITHDRAW','REENTRY']);
    expect(history[1].reason).toBeTruthy();
    expect((await rows(db.from('intakes').select('confirmed_count,admissions_open').eq('id',intake_id).single())))
      .toEqual({ confirmed_count:1, admissions_open:false });
  } finally { await second.close(); }
});
