import { test, expect, signIn } from './roles.mjs';
import { asUser, fixtures, rows } from './local.mjs';
import { fixtureId as id } from '../scripts/fixtures/academic.mjs';
import { randomUUID } from 'node:crypto';

const campus = id(100), program = id(102), section = id(103), subject = id(104);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month:'2-digit', day:'2-digit' }).format(new Date());
const day = n => new Date(Date.parse(today()+'T00:00:00Z') + n*86400000).toISOString().slice(0,10);
const list = '/dashboard/institution-admin/students';
const one = (table, key) => rows(fixtures().from(table).select('*').eq('id',key).single());
const account = async name => (await rows(fixtures().from('users').select('id')
  .eq('email',name+'@skillarc-fixtures.invalid').single())).id;
const byStudent = (db, table, student, field='student_id') => rows(db.from(table).select('*').eq(field,student).order('id'));
const users = async (browser, names) => {
  const pages = [];
  try {
    for (const name of names) {
      const page = await browser.newPage();
      pages.push(page);
      await signIn(page, name);
    }
    return pages;
  } catch(error) {
    await Promise.all(pages.map(page => page.close()));
    throw error;
  }
};

// The presence of even a closed intake switches public admission from
// direct application to mandatory cohort selection. Detach only these
// test-owned cohorts at teardown so the no-intake journey stays independent.
const cohorts = new Set();
test.afterEach(async () => {
  if (!cohorts.size) return;
  const db = fixtures();
  const keys = [...cohorts];
  await rows(db.from('enrolments').update({intake_id:null}).in('intake_id',keys));
  await rows(db.from('students').update({intake_id:null}).in('intake_id',keys));
  const deleted = await rows(db.from('intakes').delete().in('id',keys).select('id'));
  expect(deleted.map(row=>row.id).sort()).toEqual(keys.sort());
  cohorts.clear();
});

// Each case gets a distinct identity and section on this disposable stack.
// No test changes the shared main enrolment or reuses another case's history.
async function placement(name, n, formal = true) {
  const db = fixtures();
  const student = await account(name);
  const section = ['placement-learner','placement-dated'].includes(name) ? id(103) : id(n+4);
  const target = id(n), enrolment = formal ? id(n+1) : null;
  const path = '/api/students/' + student;
  const api = path + '/placement';
  const registration = 'SYN-' + name;
  const base = { institution_id:campus, program_id:program };
  const destination = 'Transfer ' + n;
  const add = (table,row) => rows(db.from(table).insert(row));
  await add('sections',{ id:target, ...base, semester:1, name:destination, faculty_advisor_id:process.env.WEB_UNASSIGNED });
  if (section !== id(103)) await add('sections',{ id:section, ...base, semester:1, name:'Original ' + n });
  await add('students',{ id:student, ...base, semester:1, section_id:section, registration_number:registration,
    intake_id: null });
  if (formal) {
    await add('intakes',{ id:id(n+2),institution_id:campus,name:'Transfer cohort ' + n,capacity:1,
      admissions_open:false,start_date:day(-30),end_date:day(90) });
    cohorts.add(id(n+2));
    await rows(db.from('students').update({ intake_id:id(n+2) }).eq('id',student));
    await add('enrolments',{ id:enrolment,...base,intake_id:id(n+2),student_id:student,section_id:section,
      trainer_id:process.env.WEB_FACULTY,status:'ACTIVE',started_at:day(-30),ended_at:day(90) });
    await add('enrolment_units',{ id:id(n+3),enrolment_id:enrolment,subject_id:subject,trainer_id:process.env.WEB_FACULTY,
      status:'ACTIVE',planned_start:day(-30),planned_end:day(90) });
    if (section === id(103)) await add('enrolment_timetable_slots',{ enrolment_id:enrolment,enrolment_unit_id:id(n+3),
      timetable_slot_id:id(120),assigned_by:await account('admin') });
  }
  const transfer = { action:'TRANSFER',request_id:randomUUID(),revision:0,section_id:section,
    enrolment_id:enrolment,target_section_id:target };
  const withdraw = { action:'WITHDRAW',request_id:randomUUID(),revision:0,section_id:section,
    enrolment_id:enrolment,confirmed:true,reason:'Synthetic departure' };
  return { db,add,student,enrolment,target,destination,api,path,transfer,withdraw,registration };
}

test('institution-admin-student-drawer-selection ignore late learner data when switching records', async ({ page, login }) => {
  const db = fixtures();
  const originalId = process.env.WEB_STUDENT;
  const targetId = process.env.WEB_NEIGHBOR;
  const studentProfile = id => rows(db.from('users').select('name,phone').eq('id',id).single());
  const original = await studentProfile(originalId);
  const target = await studentProfile(targetId);
  const details = id => db.from('student_profile_details').select('student_id').eq('student_id',id).maybeSingle();
  const hadTargetDetails = await rows(details(targetId));
  const delayed = Promise.withResolvers();
  const firstStarted = Promise.withResolvers();
  const firstDelivered = Promise.withResolvers();
  const firstPath = '**/api/students/' + originalId + '/profile';
  let requestStarted = false;
  await page.route(firstPath, async route => {
    requestStarted = true;
    try {
      const response = await route.fetch();
      firstStarted.resolve();
      await delayed.promise;
      await route.fulfill({response});
      firstDelivered.resolve(null);
    } catch (error) {
      firstStarted.resolve();
      firstDelivered.resolve(error);
    }
  }, {times:1});

  const open = async (name, email) => {
    await page.getByPlaceholder('Search by name, email or registration number...').fill(email);
    await page.getByRole('row').filter({hasText:name}).click();
    await expect(page.getByRole('heading', {name,level:2,exact:true})).toBeVisible();
  };
  const input = page.locator('input[name="name"]');
  const newPhone = '5550107';
  try {
    await login('admin', list);
    await open(original.name, 'student@skillarc-fixtures.invalid');
    await firstStarted.promise;
    await page.getByRole('button', {name:'Close student details'}).click();
    await open(target.name, 'neighbor@skillarc-fixtures.invalid');
    await expect(input).toHaveValue(target.name);
    delayed.resolve();
    expect(await firstDelivered.promise).toBeNull();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(input).toHaveValue(target.name);
    await page.locator('input[name="phone"]').fill(newPhone);
    await page.getByRole('button', {name:'Save profile',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:'Profile saved.'})).toBeVisible();
    expect(await studentProfile(targetId)).toEqual({...target,phone:newPhone});
    expect(await studentProfile(originalId)).toEqual(original);
  } finally {
    delayed.resolve();
    if (requestStarted) await firstDelivered.promise;
    await page.unroute(firstPath);
    await rows(db.from('users').update(target).eq('id',targetId));
    if (!hadTargetDetails) await rows(db.from('student_profile_details').delete().eq('student_id',targetId));
  }
});

test('placement-change-denials profile, role, destination and withdrawal validation preserve the record', async ({
  page,login,browser,
}) => {
  const { student,api,path,transfer,withdraw } = await placement('placement-guard',1100);
  const before = await one('students',student);
  await login('admin');
  const direct = await asUser('admin');
  const denied = await users(browser,['faculty','admin-au','org-admin','super-admin','program-head','hod','placement-guard']);
  try {
    for (const other of denied) {
      const status = (await other.request.get(api)).status();
      expect.soft([403,404]).toContain(status);
      expect.soft([403,404]).toContain((await other.request.post(api,{data:transfer})).status());
    }
    for (const data of [
      { ...transfer, target_section_id:transfer.section_id }, { ...transfer, target_section_id:id(711) },
      { ...transfer, target_section_id:id(203) }, { ...transfer, target_section_id:id(703) },
      { ...withdraw, reason:'  ' }, { ...withdraw, confirmed:false }, { ...withdraw, confirmed:undefined },
      { ...withdraw, effective_on: day(-1) }, { ...withdraw, revision:1 }, { ...withdraw, enrolment_id:null },
    ]) {
      const res = await page.request.post(api,{data});
      expect.soft([400,409,422]).toContain(res.status());
    }
    expect.soft((await page.request.put(path,{data:{ section_id:id(1100) }})).ok()).toBe(false);
    expect.soft((await page.request.patch(path+'/profile',{ data:{academic:{section_id:id(1100)}} })).ok()).toBe(false);
    expect.soft((await direct.from('students').update({ section_id:id(1100) }).eq('id',student)).error).toBeTruthy();
    expect.soft(await one('students',student)).toEqual(before);
    expect.soft((await page.request.delete(path)).status()).toBe(405);
    expect.soft((await direct.from('students').delete().eq('id',student)).error).toBeTruthy();
    expect(await one('students',student)).toEqual(before);
    expect(await byStudent(fixtures(),'student_placement_events',student)).toHaveLength(0);
  } finally { await Promise.all(denied.map(p => p.close())); }
});

test('placement-change-race simultaneous officers, stale state and duplicate requests have one effect', async ({
  page,login,browser,
}) => {
  const { student,api,transfer,withdraw,db,target,enrolment } = await placement('placement-race',1120);
  await login('admin');
  const [other] = await users(browser,['intake-officer']);
  try {
    const responses = await Promise.all([page.request.post(api,{data:transfer}),other.request.post(api,{data:withdraw})]);
    expect(responses.map(r=>r.status()).sort()).toEqual([200,409]);
    const moved = responses[0].ok();
    const officer = moved ? page : other;
    const data = moved ? transfer : withdraw;
    expect((await officer.request.post(api,{data})).status()).toBe(200);
    const changed = { ...(moved ? withdraw : transfer), request_id:data.request_id };
    expect((await officer.request.post(api,{data:changed})).status()).toBe(409);
    expect((await officer.request.post(api,{data:{ ...data, request_id:randomUUID() }})).status()).toBe(409);
    expect(await byStudent(db,'student_placement_events',student)).toHaveLength(1);
    expect(await one('students',student)).toMatchObject({ section_id:moved?target:null, placement_revision:1 });
    expect(await one('enrolments',enrolment)).toMatchObject({ status:moved?'ACTIVE':'WITHDRAWN' });
    expect(await one('intakes',id(1122))).toMatchObject({confirmed_count:moved?1:0,admissions_open:false});
  } finally { await other.close(); }
});

test('placement-direct-onboarding preserve a student without a formal enrolment and never revive via profile',async ({
  page, login,
}) => {
  const { student,api,path,transfer,withdraw,db,target } = await placement('placement-direct',1140,false);
  await login('admin');
  expect((await page.request.post(api,{data:transfer})).status()).toBe(200);
  const data = { ...withdraw, revision:1, section_id:target };
  expect((await page.request.post(api,{data})).status()).toBe(200);
  expect((await page.request.post(api,{data:{...data,request_id:randomUUID(),revision:2}})).status()).toBe(409);
  expect((await page.request.put(path,{data:{section_id:section}})).ok()).toBe(false);
  expect(await one('students',student)).toMatchObject({ section_id:null,placement_revision:2,withdrawn_on:today() });
  expect(await byStudent(db,'enrolments',student)).toEqual([]);
  expect(await byStudent(db,'student_placement_events',student)).toHaveLength(2);
});

test('institution-admin-students-and-sections transfer and withdraw preserve history and revoke section access in signed-in sessions', async ({
  page, login, browser,
}) => {
  const { db,add,student,enrolment,target,api,path,destination } = await placement('placement-learner',1160);
  const instructor = process.env.WEB_UNASSIGNED;
  const old = process.env.WEB_FACULTY;
  const parent = await account('unlinked');
  const fingerprint = async () => Promise.all([
    byStudent(db,'attendance_records',student), byStudent(db,'grade_entries',student),
    byStudent(db,'submissions',student),byStudent(db,'payment_plans',student),one('invoices',id(1165)),
  ]);
  const classData = { institution_id:campus, subject_id:subject, faculty_id:instructor, section_id:target, semester:1 };
  await add('faculty_subjects',{ id:id(1164), ...classData, academic_year:'2026-2027' });
  await add('timetable_slots',{ id:id(1166), ...classData, organization_id:id(1),day:'Monday',period:2,room:'New studio' });
  await add('parent_student_relations',{ id:id(1167), student_id:student,parent_id:parent,relationship:'Guardian' });
  await add('payment_plans',{ id:id(1168),student_id:student,institution_id:campus,total_amount:1500 });
  await add('invoices',{ id:id(1165),payment_plan_id:id(1168),amount_due:1500,due_date:day(20),status:'UNPAID' });
  await add('attendance_records',{ session_id:id(150), student_id:student, status:'PRESENT' });
  await add('submissions',{ assignment_id:id(140),student_id:student,status:'graded',grade:63,feedback:'Original feedback' });
  await add('grade_entries',{ column_id:id(153),student_id:student,score:63,graded_by:old });
  await add('assignments',{ id:id(1169),subject_id:subject,faculty_id:instructor,section_ids:[target],
    title:'New studio activity',type:'Assignment' });
  await add('meetings',{ id:id(1170),institution_id:campus,subject_id:subject,section_id:section,
    faculty_id:old,meeting_code:'synthetic-transfer',title:'Before transfer',is_active:true });
  await add('meeting_participants',{meeting_id:id(1170),user_id:student,is_present:true});
  const before = await fingerprint();
  const pages = await users(browser,['placement-learner','unlinked','faculty','unassigned']);
  const [learner,family,first,next] = pages;
  const client = await asUser('placement-learner');
  const guardian = await asUser('unlinked');
  const work = async actor => (await rows(actor.from('assignments').select('id')
    .in('id',[id(140),id(1169)]))).map(row=>row.id);
  const participants = () => rows(db.from('meeting_participants').select('is_present,left_at')
    .eq('user_id',student).eq('meeting_id',id(1170)).single());
  async function inRoster(staff, allowed) {
    const profile = await staff.request.get(path + '/profile');
    expect(profile.status()).toBe(allowed?200:403);
    const result = await staff.request.get('/api/students?search=placement-learner');
    expect(result.status()).toBe(200);
    expect((await result.json()).students.map(row=>row.id)).toEqual(allowed?[student]:[]);
  }
  async function access(current) {
    const ids = current === 'old'?[id(140)]:current === 'new'?[id(1169)]:[];
    expect(await work(client)).toEqual(ids);
    expect(await work(guardian)).toEqual(ids);
    await inRoster(first,current==='old');
    await inRoster(next,current==='new');
    await learner.goto('/dashboard/student/timetable');
    await expect(learner.getByText('Synthetic room 101',{ exact:true })).toHaveCount(current==='old'?5:0);
    await expect(learner.getByText('New studio',{ exact:true })).toHaveCount(current==='new'?1:0);
    await family.goto('/dashboard/parent/timetable');
    await family.getByRole('button',{ name:/^week$/i }).click();
    await expect(family.getByText('SYN101',{exact:true})).toHaveCount(current==='old'?5:current==='new'?1:0);
    await expect(family.getByText(/Section Transfer 1160/)).toHaveCount(current==='new'?1:0);
  }
  try {
    await login('admin',list);
    const manage = page.getByRole('button',{name:'Manage enrolment for [Synthetic] placement-learner',exact:true});
    const dialog = page.getByRole('dialog',{name:'Manage enrolment'});
    await manage.click();
    const picker = dialog.getByLabel('New section');
    await expect(picker).toBeVisible();
    expect(await picker.locator('option').allTextContents()).not.toEqual(expect.arrayContaining([expect.stringContaining('Design studio')]));
    await access('old');
    await picker.selectOption(target);
    await dialog.getByRole('button',{name:'Transfer student'}).click();
    await expect(dialog.getByText('Transfer recorded for '+today())).toBeVisible();
    await expect(dialog.getByText('Current section · '+destination)).toBeVisible();
    await access('new');
    expect(await participants()).toMatchObject({is_present:false,left_at:expect.any(String)});
    expect(await rows(client.from('meetings').select('id').eq('id',id(1170)))).toEqual([]);
    expect(await one('enrolments',enrolment)).toMatchObject({ section_id:target, status:'ACTIVE',trainer_id:null });
    expect(await one('enrolment_units',id(1163))).toMatchObject({ status:'ACTIVE',trainer_id:instructor });
    const slot = await rows(db.from('enrolment_timetable_slots').select('retired_at').eq('enrolment_id',enrolment).single());
    expect(Date.parse(slot.retired_at)).toBeGreaterThan(0);
    expect(await one('intakes',id(1162))).toMatchObject({confirmed_count:1,admissions_open:false});
    expect(await fingerprint()).toEqual(before);
    await page.reload();
    await manage.click();
    await dialog.getByRole('radio',{name:'Withdraw',exact:true}).check();
    const confirm = dialog.getByRole('button',{name:'Confirm withdrawal'});
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Withdrawal reason').fill('Synthetic family request');
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('checkbox',{name:/I confirm withdrawal/}).check();
    await confirm.click();
    await expect(dialog.getByText('Withdrawal recorded for '+today())).toBeVisible();
    await access('none');
    expect(await fingerprint()).toEqual(before);
    expect(await one('intakes',id(1162))).toMatchObject({confirmed_count:0,admissions_open:false});
    expect(await one('students',student)).toMatchObject({ section_id:null,withdrawn_on:today() });
    expect(await one('enrolments',enrolment)).toMatchObject({ status:'WITHDRAWN',ended_at:today() });
    expect(await one('enrolment_units',id(1163))).toMatchObject({status:'WITHDRAWN'});
    const history = (await (await page.request.get(api)).json()).history;
    expect(history.map(e=>e.action)).toEqual(['WITHDRAW','TRANSFER']);
    for(const entry of history) {
      expect(entry.actor_id).toBe(await account('admin'));
      expect(entry.effective_on).toBe(today());
      expect(Date.parse(entry.created_at)).toBeGreaterThan(0);
    }
    expect(history[0]).toMatchObject({from:destination,to:'Withdrawn',reason:'Synthetic family request'});
    expect(history[1]).toMatchObject({from:'[Synthetic v1] Section A',to:destination});
    await page.reload();
    await manage.click();
    await expect(dialog.getByText('Synthetic family request')).toBeVisible();
    await expect(dialog.getByRole('button',{name:'Transfer student'})).toHaveCount(0);
    expect(await rows(client.from('attendance_records').select('status').eq('session_id',id(150)).eq('student_id',student)))
      .toEqual([{status:'PRESENT'}]);
    const denied = await family.request.get(api);
    expect(denied.status()).toBe(403);
    expect(await denied.text()).not.toContain('Synthetic family request');
  } finally {
    await Promise.all(pages.map(p => p.close()));
    await rows(db.from('parent_student_relations').delete().eq('id',id(1167)));
    await rows(db.from('faculty_subjects').delete().eq('id',id(1164)));
    await rows(db.from('timetable_slots').delete().eq('id',id(1166)));
    await rows(db.from('meetings').delete().eq('id',id(1170)));
    await rows(db.from('assignments').delete().eq('id',id(1169)));
  }
});

test('faculty-roster-withdrawal-semantics select the register by campus day, section and unit, including past members', async ({
  page, login, browser,
}) => {
  const { student,db,api,withdraw,registration } = await placement('placement-dated',1180);
  const [officer] = await users(browser,['admin']);
  await login('faculty','/dashboard/faculty/attendance');
  const checked = page.getByText(registration,{exact:true});
  async function register(offset) {
    await page.locator('input[type=date]').fill(day(offset));
    const period = page.getByRole('button',{name:/Period 2.*10:15/});
    await period.click();
    await expect(period).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('input[type=date]')).toHaveValue(day(offset));
    await expect(page.getByText('Loading attendance…')).toHaveCount(0);
    await expect(page.getByText('SYN-student',{exact:true})).toBeVisible();
  }
  try {
    await register(0);
    await expect(checked).toBeVisible();
    expect.soft(await page.getByText('SYN-withdrawn',{exact:true}).count()).toBe(0);
    await register(-11);
    await expect(checked).toBeVisible();
    await rows(db.from('enrolment_units').update({planned_start:day(-10)}).eq('id',id(1183)));
    await page.reload();
    await register(-11);
    expect.soft(await checked.count()).toBe(0);
    await register(-10);
    await expect(checked).toBeVisible();
    expect((await officer.request.post(api,{data:withdraw})).status()).toBe(200);
    await page.reload();
    await register(0);
    await expect(checked).toHaveCount(0);
    await register(-1);
    await expect(checked).toBeVisible();
    await register(-12);
    await expect(checked).toHaveCount(0);
    await register(0);
    await expect(checked).toHaveCount(0);
    expect((await page.request.get('/api/students/'+student+'/profile')).status()).toBe(403);
    expect(await one('students',student)).toMatchObject({section_id:null,withdrawn_on:today()});
  } finally { await officer.close(); }
});
