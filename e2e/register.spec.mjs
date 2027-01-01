import { test, expect, signIn } from './roles.mjs';
import { asUser, fixtures, rows } from './local.mjs';
import { fixtureId as id } from '../scripts/fixtures/academic.mjs';

const campus = id(100), program = id(1490);
const day = n => new Date(Date.now() - n*86400000).toISOString().slice(0,10);
const person = async name => (await rows(fixtures().from('users').select('id')
  .eq('email',name+'@skillarc-fixtures.invalid').single())).id;
const read = async (table, key) => rows(fixtures().from(table).select('*').eq('id',key).single());

async function setup(number, learner, attended = 0, total = 0) {
  const db = fixtures();
  const [teacher, colleague, student] = await Promise.all(['register-teacher','register-colleague',learner].map(person));
  const subject = id(number+46), section = id(number), name = 'Register ' + number, registration = 'SYN-' + learner;
  // Admissions validates the complete unit catalog. Dedicated teaching
  // fixtures must never add requirements to the application program.
  await rows(db.from('programs').upsert({
    id:program, institution_id:campus, organization_id:id(1),department_id:id(101),name:'Register studies',
  }));
  const placement = {institution_id:campus, program_id:program, semester:1};
  const add = (table,data) => rows(db.from(table).insert(data));
  await add('sections',{...placement,id:section,name});
  await add('subjects',{...placement,id:subject,name:'Register content '+number,code:'ROLL'+number});
  await add('students',{...placement,id:student,section_id:section,registration_number:registration});
  await add('enrolments',{ id:id(number+1),institution_id:campus,program_id:program,section_id:section,
    student_id:student,trainer_id:teacher,status:'ACTIVE',started_at:day(32),ended_at:day(-75) });
  await add('enrolment_units',{enrolment_id:id(number+1),subject_id:subject,trainer_id:teacher,
    status:'ACTIVE',planned_start:day(32),planned_end:day(-75)});
  await add('faculty_subjects',[teacher,colleague].map(faculty_id=>({
    faculty_id,institution_id:campus,section_id:section,subject_id:subject,semester:1,academic_year:'2026-2027',
  })));
  if (total) {
    const sessions = Array.from({length:total},(_,i)=>({
      id:id(number+2+i),section_id:section,subject_id:subject,faculty_id:teacher,
      period:2,attendance_date:day(i+2),session_notes:'Register '+i,
    }));
    await add('attendance_sessions',sessions);
    await add('attendance_records',sessions.map((session,i)=>({
      id:id(number+24+i),session_id:session.id,student_id:student,status:i<total-attended?'ABSENT':'PRESENT',notes:'Before '+i,
    })));
  }
  return {db,teacher,student,section,subject,registration,add,number,learner};
}

async function sheet(page, group, offset=2, admin=false) {
  await page.goto(admin ? '/dashboard/institution-admin/attendance' : '/dashboard/faculty/attendance');
  if (admin) await page.getByRole('button',{name:'Roster Sheets'}).click();
  const select = (label,value) => page.getByRole('combobox',{name:label,exact:true}).selectOption(value);
  await select('Program',program);
  await select('Semester','1');
  await select('Section',group.section);
  await select('Subject',group.subject);
  await page.getByLabel('Class date',{exact:true}).fill(day(offset));
  if (admin) await select('Period','2');
  else await page.getByRole('button',{name:/Period 2.*10:15/}).click();
  const row = page.getByRole('group',{name:group.registration,exact:true});
  await expect(row).toBeVisible();
  return row;
}
const mark = (row, name) => row.getByRole('button',{name,exact:true});
const save = page => page.getByRole('button',{name:'Save Attendance & Notes',exact:true});
const reason = page => page.getByLabel('Reason for correction',{exact:true});
const history = async session => rows(fixtures().from('attendance_revisions').select('*')
  .eq('session_id',session).order('revision'));


test('faculty-attendance-overwrite-conflicts simultaneous first entry, correction, stale read and another instructor', async ({
  page, login, browser,
}) => {
  const group = await setup(1200,'register-learner');
  const {db,teacher,student,section,subject} = group;
  const sessions = () => rows(db.from('attendance_sessions').select('*').eq('section_id',section));
  const marks = () => rows(db.from('attendance_records').select('*').eq('student_id',student));
  const other = await browser.newPage();
  const peer = await browser.newPage();
  try {
    await Promise.all([login('register-teacher'),signIn(other,'register-teacher'),signIn(peer,'register-colleague')]);
    const [first,second] = await Promise.all([sheet(page,group), sheet(other,group)]);
    await mark(first,'Present').click();
    await mark(second,'Absent').click();
    await Promise.all([save(page).click(),save(other).click()]);
    await expect.poll(async () => (await sessions()).length).toBe(1);
    const [session] = await sessions();
    expect(session).toMatchObject({faculty_id:teacher,section_id:section,subject_id:subject,revision:1});
    const [initial] = await marks();
    expect(['PRESENT','ABSENT']).toContain(initial.status);
    const winner = initial.status === 'PRESENT' ? page : other;
    const stale = winner === page ? other : page;
    await expect(stale.getByText(/register changed/i).first()).toBeVisible();
    expect(await sessions()).toHaveLength(1);
    expect(await marks()).toHaveLength(1);
    expect(await history(session.id)).toHaveLength(1);
    await stale.getByRole('button',{name:'Reload register'}).click();
    await expect(mark(stale,initial.status === 'PRESENT' ? 'Present' : 'Absent')).toHaveAttribute('aria-pressed','true');
    const locked = await sheet(peer,group);
    await expect(mark(locked,'Late')).toBeDisabled();
    await expect(save(peer)).toBeDisabled();
    await expect(peer.getByText(/Only the original faculty member/i).first()).toBeVisible();
    await expect(peer.getByRole('button',{name:/overwrite/i})).toHaveCount(0);

    const edit = await sheet(winner,group);
    await mark(edit,'Late').press('Enter');
    await reason(winner).fill('  ');
    await expect(save(winner)).toBeDisabled();
    expect(await marks()).toEqual([initial]);
    await reason(winner).fill('Arrival confirmed');
    await save(winner).click();
    await expect.poll(async () => (await history(session.id)).length).toBe(2);
    const [recorded,corrected] = await history(session.id);
    expect(recorded.previous_state).toBeNull();
    expect(corrected).toMatchObject({actor_id:teacher,reason:'Arrival confirmed',revision:2,
      previous_state:{records:[{id:initial.id,student_id:student,status:initial.status}]},
      resulting_state:{records:[{id:initial.id,student_id:student,status:'LATE'}]}});
    expect(Date.parse(corrected.created_at)).toBeGreaterThanOrEqual(Date.parse(recorded.created_at));

    await mark(stale,'Approved').click();
    await reason(stale).fill('Outdated edit');
    await save(stale).click();
    await expect(stale.getByText(/register changed/i).first()).toBeVisible();
    expect(await history(session.id)).toHaveLength(2);
    expect(await marks()).toEqual([{...initial,status:'LATE'}]);
    await stale.getByRole('button',{name:'Reload register'}).click();
    await expect(mark(stale,'Late')).toHaveAttribute('aria-pressed','true');
    await rows(db.from('faculty_subjects').delete().eq('faculty_id',teacher).eq('section_id',section));
    await mark(stale,'Absent').click();
    await reason(stale).fill('After reassignment');
    await save(stale).click();
    await expect(stale.getByText(/no longer have access/i).first()).toBeVisible();
    expect(await history(session.id)).toHaveLength(2);
    expect(await marks()).toEqual([{...initial,status:'LATE'}]);
  } finally {
    await Promise.all([other.close(),peer.close()]);
  }
});

test('institution-admin-attendance change only the intended mark and recompute student, parent and staff views',async ({
  page,login,browser,
}) => {
  const group = await setup(1250,'register-child',14,20);
  const {student,teacher,add,number} = group;
  const officer = await person('admin');
  await add('parent_student_relations',{parent_id:await person('register-family'),student_id:student,relationship:'Guardian'});
  const learner = await browser.newPage(), family = await browser.newPage(), instructor = await browser.newPage();
  async function totals(count) {
    const rate = count*5;
    await Promise.all([learner.goto('/dashboard/student/attendance'),family.goto('/dashboard/parent/attendance')]);
    await expect(learner.getByText(count+' of 20 sessions marked')).toBeVisible();
    await expect(learner.getByText(rate+'%',{exact:true}).first()).toBeVisible();
    await expect(family.getByText(rate+'%',{exact:true}).first()).toBeVisible();
    await expect(learner.getByText(/Detainment|Eligible for Final Exams/)).toHaveCount(0);
    await expect(learner.getByRole('heading',{name:rate<75?'Attendance Recovery Action':'Attendance target met'})).toBeVisible();
    if (rate < 75) await expect(family.getByText(/4 more consecutive classes/)).toBeVisible();
    else await expect(family.getByText(/below the 75%/)).toHaveCount(0);
    const row = await sheet(instructor,group);
    await expect(row.getByText(new RegExp('Cumulative: '+rate+'%'))).toBeVisible();
    await expect(row.getByText(/Below 80%/)).toHaveCount(rate<80 ? 1 : 0);
    await expect(row.getByRole('button',{name:/Warning Letter/})).toHaveCount(0);
  }
  try {
    await Promise.all([login('admin'),signIn(learner,'register-child'),signIn(family,'register-family'),
      signIn(instructor,'register-teacher')]);
    await totals(14);
    for (const [i,label,status] of [[0,'Present','PRESENT'],[1,'Approved','APPROVED_ABSENCE'],[2,'Late','LATE']]) {
      const session = id(number+2+i), markKey = id(number+24+i);
      const before = await read('attendance_records',markKey);
      const row = await sheet(page,group,2+i,true);
      await expect(mark(row,'Absent')).toHaveAttribute('aria-pressed','true');
      await mark(row,label).click();
      await expect(save(page)).toBeDisabled();
      await reason(page).fill('Verified from roll sheet '+i);
      await save(page).click();
      await expect.poll(async ()=>(await read('attendance_records',markKey)).status).toBe(status);
      expect(await read('attendance_records',markKey)).toEqual({...before,status});
      expect(await read('attendance_sessions',session)).toMatchObject({faculty_id:teacher,revision:2,session_notes:'Register '+i});
      const [change] = await history(session);
      expect(change).toMatchObject({actor_id:officer,reason:'Verified from roll sheet '+i,
        previous_state:{records:[before]},resulting_state:{records:[{...before,status}]}});
      await totals(15+i);
    }
  } finally { await Promise.all([learner.close(),family.close(),instructor.close()]); }
});
test('institution-admin-warnings one private advisory below 80%, clear on correction without formal or external delivery',async ({
  page,login,browser,
}) => {
  const group = await setup(1300,'register-target',16,20);
  const {student,db,registration,number} = group;
  const log = async () => Promise.all([
    ...['warning_letters','attendance_warning_letters'].map(name => rows(db.from(name).select('id').eq('student_id',student))),
    rows(db.from('notifications').select('id').eq('user_id',student)),
  ]);
  const before = await log();
  await group.add('institutions',{id:id(1353),organization_id:id(1),name:'Register peer campus'});
  await rows(db.from('users').update({institution_id:id(1353)}).eq('id',await person('register-other-admin')));
  const view = '/dashboard/institution-admin/warnings';
  const list = page.getByRole('row').filter({hasText:registration});
  const portal = await browser.newPage();
  const foreign = await browser.newPage();
  try {
    await login('admin',view);
    await expect(page.getByRole('heading',{name:'Attendance advisories'})).toBeVisible();
    await expect(list).toHaveCount(0);
    for (const [label,rate,count] of [['Absent',75,1],['Present',80,0]]) {
      const row = await sheet(page,group,6,true);
      await mark(row,label).click();
      await reason(page).fill('Roll audit '+rate);
      await save(page).click();
      await expect.poll(async ()=>(await read('attendance_records',id(number+28))).status).toBe(label.toUpperCase());
      await page.goto(view);
      await expect(list).toHaveCount(count);
      await page.reload();
      await expect(list).toHaveCount(count);
      if (count) {
        await expect(list).toContainText('75%');
        await expect(list).toContainText('15 of 20');
        await expect(page.getByRole('button',{name:/send|issue|print/i})).toHaveCount(0);
        await signIn(portal,'register-target',view);
        await expect(portal).not.toHaveURL(view);
        await signIn(foreign,'register-other-admin',view);
        await expect(foreign.getByRole('heading',{name:'Attendance advisories'})).toBeVisible();
        await expect(foreign.getByText(registration)).toHaveCount(0);
      }
      expect(await log()).toEqual(before);
      const direct = await asUser('register-target');
      const data = await direct.from('attendance_revisions').select('actor_id').eq('session_id',id(number+6));
      expect(data.data??[]).toHaveLength(0);
    }
  } finally { await Promise.all([portal.close(),foreign.close()]); }
});
test('attendance-personal-records session members and linked families read only their own marks',async () => {
  const db = fixtures();
  const peer = await person('junior');
  const student = await person('student');
  const record = {id:id(1352),session_id:id(150),student_id:peer,status:'LATE',notes:'Synthetic individual note'};
  await rows(db.from('attendance_records').insert(record));
  try {
    for (const [name,allowed,denied] of [['student',student,peer],['junior',peer,student],['guardian',student,peer]]) {
      const client = await asUser(name);
      const data = await rows(client.from('attendance_records').select('id,student_id').eq('session_id',id(150)));
      expect.soft(data.some(d=>d.student_id===allowed)).toBe(true);
      expect.soft(data.some(d=>d.student_id===denied)).toBe(false);
    }
    const dbTeacher = await asUser('faculty');
    const forbidden = await dbTeacher.from('attendance_records').update({status:'ABSENT'}).eq('id',id(1352)).select();
    expect.soft(forbidden.data ?? []).toEqual([]);
    expect.soft(await read('attendance_records',id(1352))).toEqual(record);
  } finally { await rows(db.from('attendance_records').delete().eq('id',id(1352))); }
});

test('attendance-advisories-disabled organization opt-out hides staff monitoring and rejects the direct route',async ({
  page,login,browser,
}) => {
  const view = '/dashboard/institution-admin/warnings';
  await login('admin-au','/dashboard/institution-admin/attendance');
  await expect(page.getByRole('heading',{name:'Institutional Analytics'})).toBeVisible();
  await expect(page.getByRole('link',{name:'Interventions'})).toHaveCount(0);
  expect.soft(await page.getByText('At-Risk Sections',{exact:true}).count()).toBe(0);
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Search pages and records' });
  await input.fill('Interventions');
  await expect.soft(page.getByText('Interventions',{exact:true})).toHaveCount(0,{timeout:1500});
  await page.keyboard.press('Escape');
  await page.goto(view);
  await expect.soft(page).not.toHaveURL(view,{timeout:3000});
  await expect.soft(page.getByRole('heading',{name:'Attendance advisories'})).toHaveCount(0,{timeout:1000});
  const staff = await browser.newPage();
  try {
    await signIn(staff,'faculty-unconfigured','/dashboard/faculty/attendance');
    await staff.getByRole('button',{name:/Period 2.*10:15/}).click();
    await expect(staff.getByText(/Cumulative: 74.5%/)).toBeVisible();
    await expect(staff.getByText('Below 80%',{exact:true})).toHaveCount(0);
  } finally { await staff.close(); }
});

test('faculty-course-register-correction assigned extra classes without a schedule use the same marks and audit history',async ({
  page,login,
}) => {
  const group = await setup(1360,'register-course',0,1);
  const detail = '/dashboard/faculty/subjects/'+group.subject;
  await login('register-teacher',detail);
  await page.getByRole('button',{name:'Attendance',exact:true}).click();
  await page.getByLabel('Attendance section').selectOption(group.section);
  await page.getByLabel('Class date',{exact:true}).fill(day(2));
  await page.getByLabel('Attendance period').selectOption('2');
  const row = page.getByRole('row').filter({hasText:group.registration});
  await expect(mark(row,'Absent')).toHaveAttribute('aria-pressed','true');
  await mark(row,'Present').click();
  const commit = page.getByRole('button',{name:'Save Attendance',exact:true});
  await expect(commit).toBeDisabled();
  await reason(page).fill('Course register check');
  await commit.click();
  await expect(page.getByText('Attendance records saved successfully.',{exact:true})).toBeVisible();
  await expect(mark(await sheet(page,group),'Present')).toHaveAttribute('aria-pressed','true');
  const [change] = await history(id(1362));
  expect(change).toMatchObject({reason:'Course register check',actor_id:group.teacher,
    previous_state:{session_notes:'Register 0',records:[{status:'ABSENT',notes:'Before 0'}]},
    resulting_state:{session_notes:'Register 0',records:[{status:'PRESENT',notes:'Before 0'}]}});
});
