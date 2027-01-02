import { test, expect, signIn } from './roles.mjs';
import { asUser, fixtures, rows } from './local.mjs';
import { fixtureId as id } from '../scripts/fixtures/academic.mjs';

const builder = (section=103, program=102) =>
  '/dashboard/institution-admin/timetable/builder?semester=1&program=' + id(program) + '&section=' + id(section);
const person = async name => (await rows(fixtures().from('users').select('id')
  .eq('email',name+'@skillarc-fixtures.invalid').single())).id;
const forSection = (section, day='Monday') => fixtures().from('timetable_slots').select('*')
  .eq('section_id',id(section)).eq('day',day).eq('period',2).is('week_id',null);
const rpc = (client, input) => client.rpc('change_timetable_slot',{p_change:input});
const change = (section,subject,faculty,fields={}) => ({
  section_id:id(section), semester:1, subject_id:id(subject),faculty_id:faculty,
  day:'Monday',period:2,room:'Shared studio',delivery_mode:'ON_CAMPUS', ...fields,
});

async function extraSection(n,faculty,base=100) {
  const db = fixtures();
  const subject = id(n+1);
  const section = id(n);
  const program = id(base===100 ? 1491 : 1492);
  await rows(db.from('programs').upsert({id:program,institution_id:id(base),organization_id:id(base/100),
    department_id:id(base+1),name:'Schedule studies'}));
  const course = { semester:1, institution_id:id(base),program_id:program };
  await rows(db.from('sections').insert({ ...course,id:section,name:'Schedule group '+n }));
  await rows(db.from('subjects').insert({ ...course,id:subject,name:'Studio '+n,code:'BOX'+(n+1),credits:3 }));
  await rows(db.from('faculty_subjects').insert({ institution_id:id(base),subject_id:subject,
    faculty_id:faculty,section_id:section,semester:1,academic_year:'2026-2027' }));
}

test('institution-admin-scheduling keyboard entry, confirmed edit and cancellation reach both calendars', async ({
  page,login,browser,
}) => {
  await login('admin',builder());
  const add = page.getByRole('button',{name:'Add Monday P2',exact:true});
  await expect(page.getByRole('button',{name:/Add Monday P3/})).toHaveCount(0);
  await expect(add).toBeVisible();
  await add.focus();
  await page.keyboard.press('Enter');
  const edit = page.getByRole('button',{name:'Edit Monday P2',exact:true});
  const dialog = page.getByRole('dialog',{name:'Monday P2'});
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await add.click();
  await dialog.getByRole('combobox',{name:'Subject',exact:true}).selectOption(id(104));
  await expect(dialog.getByRole('combobox',{name:'Faculty',exact:true})).toHaveValue(await person('faculty'));
  await dialog.getByRole('combobox',{name:'Room',exact:true}).fill('West reading room');
  await dialog.getByLabel('Notes').fill('Bring your notebook');
  await dialog.getByRole('button',{name:'Save class'}).click();
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeVisible();
  const [first] = await rows(forSection(103));
  expect(first).toMatchObject({subject_id:id(104),room:'West reading room',updated_by:await person('admin'),
    notes:'Bring your notebook',organization_id:id(1),week_id:null});
  const readers = [];
  try {
    for (const name of ['student','faculty']) {
      const tab = await browser.newPage();
      readers.push(tab);
      await signIn(tab,name,'/dashboard/'+name+'/timetable');
      await expect(tab.getByText('West reading room',{exact:true})).toBeVisible();
    }
    await page.reload();
    await edit.click();
    await expect(dialog.getByRole('combobox',{name:'Room',exact:true})).toHaveValue('West reading room');
    await expect(dialog.getByLabel('Notes')).toHaveValue('Bring your notebook');
    await dialog.getByRole('combobox',{name:'Room',exact:true}).fill('East reading room');
    await dialog.getByRole('button',{name:'Save class'}).click();
    await expect(dialog).toHaveCount(0);
    const [second] = await rows(forSection(103));
    expect(second).toMatchObject({id:first.id,room:'East reading room',notes:first.notes});
    expect(second.updated_at).not.toBe(first.updated_at);
    for (const tab of readers) {
      await tab.reload();
      await expect(tab.getByText('East reading room',{exact:true})).toBeVisible();
      await expect(tab.getByText('West reading room',{exact:true})).toHaveCount(0);
    }
    await edit.click();
    await dialog.getByRole('button',{name:'Remove class'}).click();
    await dialog.getByRole('button',{name:'Confirm removal'}).click();
    await expect(add).toBeVisible();
    expect(await rows(forSection(103))).toEqual([]);
    for (const tab of readers) {
      await tab.reload();
      await expect(tab.getByText('Synthetic room 101',{exact:true}).first()).toBeVisible();
      await expect(tab.getByText('East reading room',{exact:true})).toHaveCount(0);
    }
    // A disabled week template at the same grid position must survive.
    expect(await rows(fixtures().from('timetable_slots').select('room').eq('id',id(125)).single()))
      .toEqual({room:'Synthetic room 202'});
  } finally { await Promise.all(readers.map(tab=>tab.close())); }
});

test('scheduling-scope unauthorized builders, unrelated programs, staff and campuses cannot edit classes', async ({page,login}) => {
  const db = fixtures();
  const teacher = await person('faculty');
  const direct = await asUser('faculty');
  const entry = change(103,104,teacher,{day:'Wednesday'});
  const raw = await direct.from('timetable_slots').insert({...entry,institution_id:id(100)}).select();
  expect(raw.error).toBeTruthy();
  expect(await rows(forSection(103,'Wednesday'))).toEqual([]);
  await login('faculty',builder());
  await expect(page.getByText('Timetable Schedule Grid')).toHaveCount(0);
  await expect(page.getByRole('alert').filter({hasText:/not available/i})).toBeVisible();
  const admin = await asUser('admin');
  for (const [name,input] of [
    ['faculty',entry],['student',entry],['admin-au',entry],['program-head',change(711,712,teacher)],
    ['hod',change(703,104,teacher)],['org-admin',change(203,204,await person('faculty-au'))],
    ['admin',{...entry,subject_id:id(712)}],['admin',{...entry,faculty_id:await person('faculty-au')}],
    ['admin',{...entry,week_id:id(111)}],['admin',{...entry,semester:2}],['admin',{...entry,period:3}],
    ['admin',{...entry,delivery_mode:'ONLINE',meeting_link:'invalid'}],
  ]) {
    const result = await rpc(name==='admin' ? admin : await asUser(name),input);
    expect(result.error?.code,name).toMatch(/^(42501|22023)$/);
  }
  expect(await rows(forSection(103,'Wednesday'))).toEqual([]);
  const head = await asUser('program-head');
  const initial = await rows(rpc(head,entry));
  expect(initial.section_id).toBe(id(103));
  const assignment = {head_id:await person('program-head'),program_id:id(102),institution_id:id(100)};
  await rows(db.from('program_head_assignments').delete().match(assignment));
  const remove = {...entry,id:initial.id,updated_at:initial.updated_at,remove:true};
  try {
    expect((await rpc(head,remove)).error?.code).toEqual('42501');
    expect(await rows(forSection(103,'Wednesday'))).toEqual([initial]);
  } finally {
    await rows(db.from('program_head_assignments').insert(assignment));
    await rows(rpc(await asUser('hod'),remove));
  }
});

test('scheduling-conflicts concurrent room and teacher booking, stale editors and safe recovery', async ({
  page,login,
})=>{
  const teacher = await person('faculty'), colleague = await person('schedule-teacher');
  await extraSection(1400,teacher);
  await extraSection(1402,colleague);
  const a = await asUser('admin'), b = await asUser('intake-officer');
  const inputs = [change(1400,1401,teacher),change(1402,1403,colleague,{room:' shared   STUDIO '})];
  const race = await Promise.all([rpc(a,inputs[0]),rpc(b,inputs[1])]);
  expect(race.filter(result=>!result.error)).toHaveLength(1);
  expect(race.find(result=>result.error)?.error.message).toMatch(/room is already booked/i);
  const winner = race[0].data ? 0 : 1, loser=1-winner;
  const current = race[winner].data;
  expect(await rows(forSection(loser===1 ? 1402 : 1400))).toEqual([]);
  const recovered = await rows(rpc(b,{...inputs[loser],room:'Lab 7'}));
  expect(recovered.room).toBe('Lab 7');
  // Teacher is already scheduled Monday period 1 in the main section.
  await login('admin',builder(1400,1491));
  const add = page.getByRole('button',{name:'Add Monday P1'});
  await add.click();
  const dialog = page.getByRole('dialog',{name:'Monday P1'});
  await dialog.getByRole('combobox',{name:'Subject',exact:true}).selectOption(id(1401));
  await expect(dialog.getByRole('combobox',{name:'Faculty',exact:true})).toHaveValue(teacher);
  await dialog.getByRole('combobox',{name:'Room',exact:true}).fill('Library');
  await dialog.getByRole('button',{name:'Save class'}).click();
  await expect(dialog.getByRole('alert')).toContainText(/faculty member is already booked/i);
  await expect(dialog.getByRole('combobox',{name:'Room',exact:true})).toHaveValue('Library');
  expect(await rows(fixtures().from('timetable_slots').select('id')
    .match({section_id:id(1400),period:1,day:'Monday'}))).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();

  const draft = {...inputs[winner],id:current.id,updated_at:current.updated_at};
  const revised = await rows(rpc(a,{...draft,room:'Newer room'}));
  for (const remove of [false,true]) {
    expect((await rpc(b,{...draft,remove})).error?.message).toMatch(/changed/i);
  }
  expect(await rows(forSection(winner===0 ? 1400 : 1402))).toEqual([revised]);
});

test('scheduling-weeks dated overrides stay separate and cross-section bookings compare dates', async ({page,login})=>{
  const admin = await asUser('admin-au'), db = fixtures();
  const teacher = await person('faculty-au');
  const weeks = await rows(db.from('timetable_weeks').select('*').eq('section_id',id(203)).order('week_number'));
  expect(weeks).toHaveLength(2);
  await extraSection(1404,teacher,200);
  const [one,two] = await rows(admin.from('timetable_weeks').insert(weeks.map(week=>({
    institution_id:id(200),section_id:id(1404),semester:1,week_number:week.week_number,
    start_date:week.start_date,end_date:week.end_date,title:'Lab rotation '+week.week_number,
  }))).select().order('week_number'));
  const duplicate = await admin.from('timetable_weeks').insert({
    institution_id:id(200),section_id:id(1404),semester:1,week_number:3,
    start_date:two.start_date,end_date:two.end_date,
  });
  expect(duplicate.error).toBeTruthy();
  const entry = change(1404,1405,teacher,{week_id:one.id});
  await rows(rpc(admin,entry));
  // Other section has the same teacher on the same weekday only in week 2.
  const clash = await rpc(admin,{...entry,week_id:two.id});
  expect(clash.error?.message).toMatch(/already booked/i);
  const wrongWeek = await rpc(admin,{...entry,week_id:weeks[0].id});
  expect(wrongWeek.error).toBeTruthy();
  expect((await rpc(admin,{...entry,week_id:null})).error).toBeTruthy();
  const another = change(1404,1405,teacher,{week_id:two.id,period:1,room:'Keep this class'});
  const saved = await rows(rpc(admin,another));
  const failed = await admin.rpc('copy_timetable_week',{p_source:one.id,p_target:two.id,
    p_expected:[{id:saved.id,updated_at:saved.updated_at}]});
  expect(failed.error?.message).toMatch(/already booked/i);
  expect(await rows(db.from('timetable_slots').select('*').eq('week_id',two.id))).toEqual([saved]);
  await login('admin-au',builder(203,202));
  await expect(page.getByRole('button',{name:'Add Monday P1'})).toBeVisible();
  await expect(page.getByText('Synthetic room 101',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:/Week 2/i}).first().click();
  await expect(page.getByRole('button',{name:'Edit Monday P2'})).toBeVisible();
  await expect(page.getByText('Synthetic room 202',{exact:true}).first()).toBeVisible();
  await page.getByRole('button',{name:/Week 1/i}).first().click();
  await expect(page.getByRole('button',{name:'Add Monday P2'})).toBeVisible();
  await expect(page.getByText('Synthetic room 202',{exact:true})).toHaveCount(0);
});

test('scheduling-imports mixed faculty mappings and timetable rows report failed lines and retry consistently', async ({
  page,login,
})=>{
  await extraSection(1414,await person('faculty'));
  await login('admin','/dashboard/institution-admin/timetable');
  const endpoint = '/api/bulk-import';
  const assignment = { faculty_email:'schedule-teacher@skillarc-fixtures.invalid',
    subject_code:'BOX1415',section_name:'Schedule group 1414',semester:1,academic_year:'2026-2027' };
  const send = (entity,items,campus=100) => page.request.post(endpoint,{data:{
    institution_id:id(campus),entity,rows:items,
  }});
  const batch = [assignment,{...assignment,faculty_email:'faculty-au@skillarc-fixtures.invalid'},
    {...assignment,section_name:'Schedule group 1404'},assignment];
  const teacher = await person('schedule-teacher');
  const mappings = ()=>rows(fixtures().from('faculty_subjects').select('*').eq('faculty_id',teacher).eq('subject_id',id(1415)));
  expect((await send('faculty-subjects',batch,200)).status()).toBe(403);
  expect(await mappings()).toEqual([]);
  const result = await (await send('faculty-subjects',batch)).json();
  expect(result,result.warnings.join(' ')).toMatchObject({createdCount:1,failedRows:2,skippedCount:1});
  expect(result.warnings).toEqual([expect.stringMatching(/^Row 3/),expect.stringMatching(/^Row 4/)]);
  const first = await mappings();
  expect(first).toMatchObject([{section_id:id(1414),institution_id:id(100),semester:1}]);
  expect(await (await send('faculty-subjects',batch)).json()).toMatchObject({createdCount:0,failedRows:2,skippedCount:2});
  expect(await mappings()).toEqual(first);

  const csv = [
    'day,period,section_name,subject_code,faculty_email,room',
    'Friday,2,Schedule group 1414,BOX1415,schedule-teacher@skillarc-fixtures.invalid,Studio C',
    'Friday,1,Schedule group 1414,BOX1415,faculty-au@skillarc-fixtures.invalid,Other room',
    'Friday,1,Schedule group 1414,BOX1415,faculty@skillarc-fixtures.invalid,Wrong room',
    'Friday,2,Schedule group 1414,BOX1415,schedule-teacher@skillarc-fixtures.invalid,Studio C',
  ].join('\r\n');
  await page.getByRole('button',{name:'Import CSV'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type="file"]').setInputFiles({
    name:'schedule.csv',mimeType:'text/csv',buffer:Buffer.from(csv),
  });
  const upload = async ()=>{
    const response = page.waitForResponse(r=>r.url().endsWith(endpoint) && r.request().method()==='POST');
    await dialog.getByRole('button',{name:'Import CSV'}).click();
    return (await response).json();
  };
  expect(await upload()).toMatchObject({createdCount:1,failedRows:2,skippedCount:1});
  await expect(dialog.getByRole('alert')).toContainText(/Row 4.*booked/i);
  const timetable = ()=>rows(fixtures().from('timetable_slots').select('*').eq('section_id',id(1414)));
  const stored = await timetable();
  expect(stored).toMatchObject([{day:'Friday',period:2,faculty_id:teacher,room:'Studio C',subject_id:id(1415)}]);
  expect(await upload()).toMatchObject({createdCount:0,failedRows:2,skippedCount:2});
  expect(await timetable()).toEqual(stored);
  expect((await send('timetable',[{...assignment,period:1,day:'Friday'}],200)).status()).toBe(403);
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.goto(builder(1414,1491));
  await expect(page.getByRole('button',{name:'Edit Friday P2'})).toBeVisible();
  await expect(page.getByText('Studio C',{exact:true})).toBeVisible();
});

test('scheduling-preserve-staff editing the course list must not widen an assignment or drop its section', async ({
  page,login,
})=>{
  const teacher = await person('schedule-list'), student = await person('student');
  await extraSection(1420,teacher);
  const records = faculty=>rows(fixtures().from('faculty_subjects').select('*').eq('faculty_id',faculty).order('id'));
  const current = await records(teacher);
  expect(current).toMatchObject([{section_id:id(1420),semester:1,academic_year:'2026-2027'}]);
  await login('admin');
  const edit = (facultyId,subjectIds)=>page.request.post('/api/faculty-subjects',{data:{facultyId,subjectIds}});
  expect((await edit(teacher,[id(1421),id(104)])).ok()).toBe(true);
  expect(await records(teacher)).toEqual(expect.arrayContaining(current));
  expect((await edit(teacher,[id(1421),id(204)])).status()).toBe(400);
  expect(await records(teacher)).toEqual(expect.arrayContaining(current));
  expect(await records(teacher)).toHaveLength(2);
  expect((await edit(student,[id(1421)])).status()).toBe(400);
  expect(await records(student)).toEqual([]);
  expect((await edit(teacher,[id(1421)])).ok()).toBe(true);
  expect(await records(teacher)).toEqual(current);
});

test('scheduling-periods validate campus periods, minute zero and retained classes across settings changes', async ({
  page, login, browser,
}) => {
  const api = '/api/timetable/settings';
  const db = fixtures();
  const read = ()=>rows(db.from('institution_timetable_settings').select('*').eq('institution_id',id(100)).single());
  const before = await read();
  const period = (n,time)=>({id:'P'+n,label:'Period '+n,time});
  const body = {
    start_time:'09:00:00',end_time:'13:00:00',period_duration_minutes:60,number_of_periods:2,
    period_timings:[period(1,'09:00 – 10:00'),period(2,'10:00 – 11:00')],
  };
  const peer = await browser.newPage();
  try {
    await login('admin','/dashboard/institution-admin/timetable');
    await signIn(peer,'faculty');
    expect((await peer.request.post(api,{data:body})).status()).toBe(403);
    for (const overrides of [
      {institution_id:id(200)}, {number_of_periods:1,period_timings:body.period_timings.slice(0,1)},
      {number_of_periods:4}, {end_time:'08:05:00'}, {period_duration_minutes:0},
      {period_timings:[body.period_timings[0],period(2,'09:59 – 11:00')]},
      {period_timings:[body.period_timings[0],period(1,'10:30 – 11:00')]},
      {period_timings:[body.period_timings[0],period(2,'12:30 – 14:00')]},
    ]) {
      const response = await page.request.post(api,{data:{...body,...overrides}});
      expect([400,409]).toContain(response.status());
      expect(await read()).toEqual(before);
    }
    await page.getByRole('button',{name:'Configure Timetable'}).click();
    const editor = page.getByRole('dialog',{name:'Timetable Configuration'});
    await editor.getByLabel('College Start Time').fill('09:00');
    await editor.getByLabel('College End Time').fill('13:00');
    await editor.getByLabel('Period Duration (Minutes)').fill('60');
    await editor.getByLabel('Number of Periods').fill('2');
    await editor.getByRole('button',{name:'Auto-Generate Timings'}).click();
    await expect(editor.getByLabel('Period 1 time')).toHaveValue('09:00 – 10:00');
    const second = editor.getByLabel('Period 2 time');
    await second.fill('09:15 – 10:15');
    await editor.getByRole('button',{name:'Save Settings'}).click();
    await expect(editor.getByRole('alert')).toContainText(/period|overlap/i);
    expect(await read()).toEqual(before);
    await second.fill('10:00 – 11:00');
    await editor.getByRole('button',{name:'Save Settings'}).click();
    await expect(editor).toHaveCount(0);
    expect(await read()).toMatchObject(body);
    await page.goto(builder());
    await expect(page.getByText('09:00 – 10:00',{exact:true})).toBeVisible();
    await peer.goto('/dashboard/faculty/timetable');
    await expect(peer.getByText(/09:00 – 10:00/).first()).toBeVisible();
  } finally {
    await peer.close();
    await rows(db.from('institution_timetable_settings').upsert(before));
  }
});
