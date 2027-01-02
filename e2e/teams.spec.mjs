import {test, expect, signIn} from './roles.mjs';
import {asUser,rows} from './local.mjs';
import {fixtureId as id} from '../scripts/fixtures/academic.mjs';
import {course,section,subject,facultyPage,studentPage,adjacent} from './course.mjs';
const dashboard='/dashboard/project-groups';
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const path=(client,project)=>rows(client.from('projects').select(
  'id,title,description,subject_id,section_id,project_groups(id,group_name,revision,group_members(student_id))',
).eq('id',project));
const publish=(client,request,title,groups,overrides={})=>client.rpc('publish_project_teams',{
  p_subject:subject,p_section:section,p_request:id(request),p_title:title,p_description:'Read field notes',
  p_groups:groups,...overrides,
});
const change=(client,group,name,ids,extra={})=>client.rpc('revise_project_team',{
  p_subject:subject,p_group:group.id,p_expected:group.revision,p_name:name,p_members:ids,...extra,
});
const send=(client,group,extra={})=>client.rpc('send_team_notice',{
  p_subject:subject,p_group:group.id,p_revision:group.revision,p_request:id(1594),
  p_title:'Meet by the plane tree',p_message:'Bring a notebook.',...extra,
});
const roster=(name,...memberIds)=>({name,memberIds});

test('student-project-groups the assigned instructor publishes, changes membership and reaches only the current team',async ({login,page,browser})=>{
  const {db,reader,partner}=await course();
  const title='Team field survey';
  await login('lab-tutor',dashboard);
  await button(page,'Team Creation Workspace').click();
  const select=page.getByRole('combobox').filter({has:page.getByRole('option',{name:'Select subject...'})});
  await expect(select.getByRole('option',{name:/LAB1501.*Studio 1/})).toHaveCount(1,{timeout:4000});
  await select.selectOption({label:'Field notes (LAB1501) - Sec Studio 1'});
  await expect(page.getByText('2 selected',{exact:true})).toBeVisible();
  await expect(page.getByText(/lab-visitor/)).toHaveCount(0);
  await page.getByPlaceholder('e.g. Alpha Team').fill('Near bank');
  await page.getByPlaceholder('Enter the project title...').fill(title);
  await button(page,'Randomly Generate Teams').click();
  await expect(page.getByText('Near bank 1',{exact:true})).toBeVisible();
  await expect(page.getByText(/% Synergy|Frontend Developer|Backend Developer|\bFemale\b/)).toHaveCount(0);
  await button(page,'Publish Allocation').click();
  await expect(page.getByRole('heading',{name:title})).toBeVisible();
  await page.reload();
  await button(page,'View groups').first().click();
  await expect(page.getByText('Near bank 1',{exact:true})).toBeVisible();
  const [project]=await rows(db.from('projects').select('id').eq('title',title));
  const [created]=await path(db,project.id);
  expect(created).toMatchObject({subject_id:subject,section_id:section,project_groups:[{group_name:'Near bank 1',revision:1}]});
  expect(created.project_groups[0].group_members).toHaveLength(2);
  const member=await browser.newPage();
  try{
    await signIn(member,'lab-partner',dashboard);
    await expect(member.getByText(title,{exact:true})).toBeVisible();
    await expect(member.getByText('[Synthetic] lab-reader',{exact:true})).toBeVisible();
    await expect(member.getByText(/lab-reader@/)).toHaveCount(0);
    await member.goto(studentPage);
    await button(member,'Project Groups').click();
    await expect(member.getByText('Near bank 1',{exact:true})).toBeVisible();
    await page.goto(facultyPage);
    await button(page,'Roster').click();
    await button(page,'Project Groups').click();
    const projectPane=page.getByRole('article').filter({hasText:title});
    await button(projectPane,'Edit team').click();
    await page.getByPlaceholder('Team name',{exact:true}).fill('North bank');
    const editor=page.getByRole('dialog',{name:'Edit team'});
    await editor.getByRole('checkbox',{name:/lab-partner/}).uncheck();
    await button(editor,'Save changes').click();
    await expect(projectPane.getByText('North bank',{exact:true})).toBeVisible();
    await expect.poll(()=>path(db,project.id)).toMatchObject([{project_groups:[{revision:2,group_members:[{student_id:reader}]}]}]);
    await member.goto(dashboard);
    await expect(member.getByText(title,{exact:true})).toHaveCount(0);
    const former=await asUser('lab-partner');
    expect(await path(former,project.id)).toEqual([]);
    const active=await asUser('lab-reader');
    expect(await path(active,project.id)).toMatchObject([{project_groups:[{group_name:'North bank'}]}]);
    await button(projectPane,'Send update').click();
    await page.getByPlaceholder('Update title').fill('Survey checklist');
    await page.getByPlaceholder('Write your update...').fill('Review your checklist.');
    await button(page.getByRole('dialog',{name:'Send team update'}),'Send update').click();
    await expect(page.getByText('Update sent to the team',{exact:true})).toBeVisible();
    const notifications=await rows(db.from('notifications').select('user_id,title,message')
      .eq('title','Survey checklist').in('user_id',[reader,partner]));
    expect(notifications).toEqual([{user_id:reader,title:'Survey checklist',message:'Review your checklist.'}]);
  } finally {await member.close();}
});

test('team-allocation-boundaries only current members can see a team, only its assigned owner can change it',async ()=>{
  const {db,reader,partner,visitor,teacher,other}=await course();
  const client=await asUser('lab-tutor');
  const title='Team allocation permissions';
  const projectId=await rows(publish(client,1590,title,[roster('East',reader),roster('West',partner)]));
  const whole=await path(db,projectId);
  expect(whole).toHaveLength(1);
  const groups=whole[0].project_groups;
  expect(groups).toHaveLength(2);
  const first=groups.find(g=>g.group_name==='East'), second=groups.find(g=>g.group_name==='West');
  const student=await asUser('lab-reader');
  expect(await path(student,projectId)).toMatchObject([{project_groups:[{group_name:'East'}]}]);
  expect(await rows(student.from('project_groups').select('*').eq('id',second.id))).toEqual([]);
  expect(await rows(student.from('group_members').select('*').eq('group_id',second.id))).toEqual([]);
  const direct=await client.from('group_members').insert({group_id:first.id,student_id:visitor});
  expect(direct.error).toBeTruthy();
  for(const name of ['student-au','lab-second','unassigned','lab-visitor','lab-family','admin-au','faculty-au']){
    const outsider=await asUser(name);
    expect(await path(outsider,projectId)).toEqual([]);
    expect(await rows(outsider.from('group_members').select('*').eq('group_id',first.id))).toEqual([]);
    expect((await change(outsider,first,'Secret',[reader])).error).toBeTruthy();
    expect((await send(outsider,first)).error).toBeTruthy();
    expect((await publish(outsider,1591,'Invalid owner',[roster('Alpha',reader)])).error).toBeTruthy();
  }
  for(const name of ['lab-reader','lab-partner','admin','super-admin','org-admin']){
    const outsider=await asUser(name);
    expect((await change(outsider,first,'Secret',[reader])).error).toBeTruthy();
    expect((await send(outsider,first)).error).toBeTruthy();
  }
  for(const members of [[],[visitor],[partner],[teacher],[other],[reader,reader],[reader,visitor]]){
    expect((await change(client,first,'Changed',members)).error).toBeTruthy();
  }
  expect((await change(client,first,'West',[reader])).error).toBeTruthy();
  expect((await change(client,first,'East',[reader],{p_subject:id(104)})).error).toBeTruthy();
  expect((await send(client,first,{p_subject:id(104)})).error).toBeTruthy();
  const members=await rows(db.from('group_members').select('*').eq('group_id',first.id));
  await rows(db.from('enrolment_units').update({status:'WITHDRAWN'}).eq('id',id(1510)));
  try{
    expect(await path(student,projectId)).toEqual([]);
    expect(await rows(student.from('group_members').select('*').eq('group_id',first.id))).toEqual([]);
    expect((await send(client,first)).error).toBeTruthy();
    expect((await change(client,first,'Preserve',[reader])).error).toBeTruthy();
    expect(await rows(db.from('group_members').select('*').eq('group_id',first.id))).toEqual(members);
  }finally{await course();}
  await rows(db.from('faculty_subjects').delete().eq('id',id(1504)));
  try{
    expect(await path(client,projectId)).toEqual([]);
    expect((await change(client,first,'Changed',[reader])).error).toBeTruthy();
    expect((await send(client,first)).error).toBeTruthy();
    expect(await path(db,projectId)).toEqual(whole);
  }finally{await course();}
  expect(await rows(db.from('notifications').select('id').eq('title','Meet by the plane tree'))).toEqual([]);
});

test('team-allocation-concurrency no partial publication, duplicate teams, stale edits or repeated notices',async ()=>{
  const {db,reader,partner,visitor}=await course();
  const a=await asUser('lab-tutor'), b=await asUser('lab-tutor');
  const title='Survey coordination';
  const good=roster('North',reader);
  for(const invalid of [[],[good,roster('South',reader)],[good,roster('North ',partner)],
    [good,roster('Missing')],[good,roster('Wrong',visitor)],[good,roster('',partner)],[null],{},null]){
    expect((await publish(a,1592,title,invalid)).error).toBeTruthy();
  }
  expect((await publish(a,1592,title,[good],{p_section:adjacent})).error).toBeTruthy();
  expect(await rows(db.from('projects').select('id').eq('title',title))).toEqual([]);
  const pair=await Promise.all([a,b].map(c=>rows(publish(c,1592,title,[good]))));
  expect(pair[1]).toBe(pair[0]);
  expect((await publish(a,1592,'Other',[good])).error).toBeTruthy();
  expect(await rows(db.from('projects').select('id').eq('title',title))).toEqual([{id:pair[0]}]);
  const [created]=await path(db,pair[0]);
  const [g]=created.project_groups;
  const updates=await Promise.all([change(a,g,'Delta',[reader,partner]),change(b,g,'Valley',[partner])]);
  expect(updates.filter(u=>!u.error)).toHaveLength(1);
  const [result]=await path(db,pair[0]);
  const [revised]=result.project_groups;
  expect(revised.revision).toBe(2);
  expect(revised.group_name).toBe(updates[0].error?'Valley':'Delta');
  expect(revised.group_members.map(m=>m.student_id).sort()).toEqual(updates[0].error?[partner]:[partner,reader].sort());
  expect((await change(b,g,'Overwritten',[reader])).error).toBeTruthy();
  expect((await send(b,g)).error).toBeTruthy();
  expect(await path(db,pair[0])).toEqual([result]);
  const notices=await Promise.all([a,b].map(c=>rows(send(c,revised))));
  expect(notices).toEqual([revised.group_members.length,revised.group_members.length]);
  expect((await send(a,revised,{p_message:'Changed'})).error).toBeTruthy();
  const inbox=await rows(db.from('notifications').select('user_id').eq('title','Meet by the plane tree'));
  expect(inbox.map(n=>n.user_id).sort()).toEqual(revised.group_members.map(m=>m.student_id).sort());
});

test('faculty-project-teams preview, cancel, publish and immediately edit both manual and automatic allocations',async({page,login})=>{
  const {db,reader,partner}=await course();
  const project='Shoreline markers';
  await login('lab-tutor',facultyPage);
  await button(page,'Roster').click();
  await button(page,'Project Groups').click();
  await button(page,'Auto Generate').click();
  await page.getByRole('combobox',{name:'Team section'}).selectOption(section,{timeout:5000});
  await page.getByLabel('Project title',{exact:true}).fill(project);
  await button(page,'Generate Teams').click();
  await expect(page.getByText('1 team',{exact:true})).toBeVisible();
  expect(await rows(db.from('projects').select('id').eq('title',project))).toEqual([]);
  await button(page,'Publish Generated Teams').click();
  const panel=page.getByRole('article').filter({hasText:project});
  await expect(panel).toBeVisible();
  await button(panel,'Edit team').click();
  await page.getByPlaceholder('Team name',{exact:true}).fill('Slope');
  await button(page.getByRole('dialog',{name:'Edit team'}),'Save changes').click();
  await expect(panel.getByText('Slope',{exact:true})).toBeVisible();
  const [created]=await rows(db.from('projects').select('id').eq('title',project));
  expect(await path(db,created.id)).toMatchObject([{project_groups:[{revision:2,group_name:'Slope'}]}]);
  await button(page,'New Allocate').click();
  await page.getByRole('combobox',{name:'Team section'}).selectOption(section);
  const field=page.getByPlaceholder('e.g. Team Alpha, Project Heroes...');
  const title='Railway bridge';
  await field.fill('Pier');
  await page.getByPlaceholder('Enter project name...').fill(title);
  const member=page.getByRole('checkbox',{name:/lab-reader/});
  const peer=page.getByRole('checkbox',{name:/lab-partner/});
  await member.check();
  await button(page,'Add This Team').click();
  await expect(member).toBeDisabled();
  await field.fill('Pillar');
  await peer.check();
  await button(page,'Add This Team').click();
  await button(page,'Publish All Teams (2)').click();
  const manual=page.getByRole('article').filter({hasText:title});
  await expect(manual).toBeVisible();
  const [other]=await rows(db.from('projects').select('id').eq('title',title));
  const [saved]=await path(db,other.id);
  expect(saved.project_groups).toHaveLength(2);
  expect(saved.project_groups.flatMap(g=>g.group_members.map(m=>m.student_id)).sort()).toEqual([reader,partner].sort());
  await button(manual,'Edit team').first().click();
  const modal=page.getByRole('dialog',{name:'Edit team'});
  await modal.getByPlaceholder('Team name').fill('Discard this');
  await button(modal,'Cancel').click();
  expect(await path(db,other.id)).toEqual([saved]);
});

test('team-oversight independent teaching duties and program, department and campus scope',async({login,page})=>{
  const {db,reader}=await course();
  const title='Riparian habitat';
  const key=await rows(publish(await asUser('lab-tutor'),1598,title,[roster('Grasses',reader)]));
  const original=await path(db,key);
  const group=original[0].project_groups[0];
  for(const name of ['admin','super-admin','org-admin','hod']){
    const admin=await asUser(name);
    expect(await path(admin,key)).toEqual(original);
    expect((await change(admin,group,'Changed',[reader])).error).toBeTruthy();
    expect((await send(admin,group)).error).toBeTruthy();
  }
  const alias='program-head';
  const head=await asUser(alias);
  const {data:{user}}=await head.auth.getUser();
  const assignment={head_id:user.id,program_id:id(1500),institution_id:id(100)};
  const visible=()=>page.getByRole('heading',{name:title,exact:true});
  const classes=async()=>rows(head.rpc('my_project_classes'));
  await login(alias,dashboard);
  await expect(button(page,'Published Projects')).toBeVisible();
  await expect(visible()).toHaveCount(0);
  expect(await path(head,key)).toEqual([]);
  await rows(db.from('program_head_assignments').insert(assignment));
  try {
    expect(await path(head,key)).toEqual(original);
    await page.reload();
    await expect(visible()).toBeVisible();
    await visible().locator('../..').getByRole('button',{name:'View groups'}).click();
    await expect(page.getByRole('heading',{name:'Grasses',exact:true})).toBeVisible();
    await expect(page.getByText('[Synthetic] lab-reader',{exact:true}).first()).toBeVisible();
    expect((await change(head,group,'Changed',[reader])).error).toBeTruthy();
    expect((await publish(head,1599,'No assignment',[roster('A',reader)])).error).toBeTruthy();
    expect(await classes()).not.toContainEqual(expect.objectContaining({id:subject}));
  } finally {
    await rows(db.from('program_head_assignments').delete().match(assignment));
  }
  await page.reload();
  await expect(visible()).toHaveCount(0);
  expect(await path(head,key)).toEqual([]);
  const duties={id:id(1599),faculty_id:user.id,section_id:section,subject_id:subject,institution_id:id(100),
    semester:1,academic_year:'2026-2027'};
  await rows(db.from('faculty_subjects').insert(duties));
  try {
    expect(await classes()).toContainEqual(expect.objectContaining({id:subject,section_id:section}));
    const own=await rows(publish(head,1599,'Separate teaching',[roster('A',reader)]));
    expect(await path(head,own)).toHaveLength(1);
    expect((await change(head,group,'Changed',[reader])).error).toBeTruthy();
    await rows(db.from('faculty_subjects').delete().eq('id',duties.id));
    expect(await path(head,own)).toEqual([]);
  } finally {await rows(db.from('faculty_subjects').delete().eq('id',duties.id));}
  expect(await path(db,key)).toEqual(original);
});

test('team-publish-recovery retry after losing an acknowledgement creates one project at a phone width',async({login,page})=>{
  const {db}=await course();
  const title='A pond survey';
  const saved=()=>rows(db.from('projects').select('id,project_groups(id,group_members(student_id))').eq('title',title));
  await page.setViewportSize({width:390,height:844});
  await login('lab-tutor',dashboard);
  await button(page,'Team Creation Workspace').press('Enter');
  await page.getByRole('combobox',{name:'Subject and section'}).selectOption({label:'Field notes (LAB1501) - Sec Studio 1'});
  await expect(page.getByText('2 selected',{exact:true})).toBeVisible();
  await page.getByRole('textbox',{name:'Project title'}).fill(title);
  await button(page,'Randomly Generate Teams').press('Enter');
  const submit=button(page,'Publish Allocation');
  await expect(submit).toBeEnabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
  let dropped=false;
  // Let the first request commit locally. Lose only its acknowledgement.
  await page.route('**'+dashboard+'*',async route=>{
    if (dropped || route.request().method()!=='POST' || !route.request().headers()['next-action']) return route.continue();
    const result=await route.fetch();
    if(!result.ok()) return route.fulfill({response:result});
    dropped=true;
    await route.abort('failed');
  });
  await submit.press('Enter');
  await expect(page.getByRole('status').filter({hasText:/Could not confirm publication/})).toBeVisible();
  expect(dropped).toBe(true);
  const before=await saved();
  expect(before).toHaveLength(1);
  expect(before[0].project_groups[0].group_members).toHaveLength(2);
  await expect(submit).toBeEnabled();
  await submit.press('Enter');
  await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading',{name:title,exact:true})).toHaveCount(1);
  expect(await saved()).toEqual(before);
});
