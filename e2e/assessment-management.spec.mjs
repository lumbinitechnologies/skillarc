import {test,expect,signIn} from './roles.mjs';
import {asUser,fixtures,rows} from './local.mjs';
import {messages} from './mail.mjs';
import {fixtureId as id} from '../scripts/fixtures/academic.mjs';
import {task,course,person,subject,section,facultyPage,assignmentPage} from './course.mjs';
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const open=(p)=>button(p,'Assignments').click();
const item=(p,name)=>p.locator('div').filter({has:p.getByRole('heading',{name,exact:true})})
  .filter({has:p.getByTitle('Delete',{exact:true})}).last();
const edit=(p,name)=>item(p,name).getByTitle('Edit',{exact:true}).click();
const save=async(p,title)=>{
  await p.getByPlaceholder(/Worksheet 1/).fill(title);
  await button(p,'Update coursework').click();
};
const titleField=p=>p.getByPlaceholder(/Worksheet 1/);
const record=key=>rows(fixtures().from('assignments').select('*').eq('id',key));
const remove=(p,name)=>item(p,name).getByTitle('Delete',{exact:true}).click();
const work=(client,key,text,rev=0)=>client.rpc('submit_coursework',{
  p_assignment:key,p_subject:subject,p_content:text,p_language:'text',p_revision:rev,
});
test('faculty-edit-and-remove update visible instructions, cancel and confirm removal of an unanswered task',async({login,page,browser})=>{
  const title='Field estimates';
  const revised='Estimate the height of a tree';
  const instructions='Use a shadow, a ruler and a second measurement.';
  const due=new Date(Date.now()+86400000).toISOString();
  const key=await task(1600,title,{due_at:due,due_date:due});
  const initial=await record(key);
  await login('lab-tutor',facultyPage);
  await open(page);
  await edit(page,title);
  await expect(titleField(page)).toHaveValue(title);
  await page.getByPlaceholder(/Paste homework guidelines/).fill(instructions);
  await save(page,revised);
  await expect(titleField(page)).toHaveCount(0);
  await page.reload();
  await open(page);
  const [changed]=await record(key);
  expect(changed).toMatchObject({title:revised,description:instructions,section_ids:[section],
    due_at:initial[0].due_at,due_date:initial[0].due_date});
  for(const alias of ['lab-second','lab-reader','faculty-au']){
    const actor=await asUser(alias);
    for(const query of [actor.from('assignments').update({title:'Out of scope'}),actor.from('assignments').delete()]){
      const denied=await query.eq('id',key).select('id');
      expect(denied.error || !denied.data.length).toBeTruthy();
    }
  }
  expect(await record(key)).toEqual([changed]);
  const student=await browser.newPage();
  try{
    await signIn(student,'lab-reader',assignmentPage(key));
    await expect(student.getByText(instructions,{exact:true}).first()).toBeVisible();
    page.once('dialog',d=>d.dismiss());
    await remove(page,revised);
    await expect(item(page,revised)).toBeVisible();
    expect(await record(key)).toEqual([changed]);
    page.once('dialog',d=>d.accept());
    await remove(page,revised);
    await expect(item(page,revised)).toHaveCount(0);
    expect(await record(key)).toEqual([]);
    await student.reload();
    await expect(student.getByText(instructions,{exact:true})).toHaveCount(0);
    await student.goto('/dashboard/student/todo');
    await expect(student.getByRole('link',{name:new RegExp(revised)})).toHaveCount(0);
    expect((await work(await asUser('lab-reader'),key,'A late response')).error).toBeTruthy();
    expect(await rows(fixtures().from('submissions').select('id').eq('assignment_id',key))).toEqual([]);
  }finally{await student.close();}
});

test('coursework-stale-editor a second open screen cannot undo a newer change or remove a changed worksheet',async({page,login,browser})=>{
  const name='Contour lines';
  const revised='Explain contour spacing';
  const key=await task(1601,name);
  const first=await browser.newPage();
  try{
    await login('lab-tutor',facultyPage);
    await open(page);
    await edit(page,name);
    await signIn(first,'lab-tutor',facultyPage);
    await open(first);
    await edit(first,name);
    await save(first,revised);
    await expect(titleField(first)).toHaveCount(0);
    const current=await record(key);
    expect(current[0].title).toBe(revised);
    await save(page,'An obsolete title');
    await expect.soft(page.getByText(/changed.*reload/i).first()).toBeVisible({timeout:2500});
    expect(await record(key)).toEqual(current);
    await page.reload();
    await open(page);
    await edit(first,revised);
    const finalName='Compare two contour maps';
    await save(first,finalName);
    await expect(titleField(first)).toHaveCount(0);
    const final=await record(key);
    const dialogs=[];
    page.on('dialog',async d=>{dialogs.push(d.message());await d.accept();});
    await remove(page,revised);
    await expect.poll(()=>dialogs.join(' ')).toMatch(/changed.*reload/i);
    expect(await record(key)).toEqual(final);
    await page.reload();
    await open(page);
    await expect(item(page,finalName)).toBeVisible();
  }finally{await first.close();}
});

const recordWork=key=>rows(fixtures().from('submissions').select('*').eq('assignment_id',key).order('student_id'));
const evidence=async(key)=>rows(fixtures().from('submission_verifications').select('*').eq('submission_id',key));
const comparisonSetup=async(number,name,duplicate=true)=>{
  const {reader}=await course();
  const key=await task(number,name);
  const answer='The water line reaches the notch in the sandstone ridge every spring. Record the depth after the rains.';
  await rows(work(await asUser('lab-reader'),key,answer));
  if (duplicate) await rows(work(await asUser('lab-partner'),key,answer));
  const list=await recordWork(key);
  const sub=list.find(s=>s.student_id===reader);
  return {key,sub,answer,list};
};
async function select(page,name){
  await button(page,'Evaluation').click();
  await page.getByRole('heading',{name,exact:true}).click();
  await page.getByText(/\d+\. \[Synthetic\] lab-reader/).click();
}
async function flags(enabled,run){
  const db=fixtures();
  const org=await rows(db.from('organizations').select('id,features').eq('id',id(1)).single());
  const set=features=>rows(db.from('organizations').update({features}).eq('id',org.id));
  await set([...org.features.filter(f=>!['plagiarism','ai_evaluation'].includes(f)),...enabled]);
  try{return await run();}finally{await set(org.features);}
}
const scan=p=>button(p,'Run Integrity Scan');
const rerun=p=>button(p,'Re-run Integrity Scan');
const compare=(p,submission,revision=1)=>p.request.post('/api/ai/detect',{data:{submissionId:submission,revision}});
test('comparison-feature-boundary an unlicensed or unrelated account cannot process answers or read reports',async({page,login,browser,request})=>{
  const name='Sediment notes';
  const {key,sub,list}=await comparisonSetup(1602,name);
  await flags([],async()=>{
    await login('lab-tutor',facultyPage);
    await select(page,name);
    await expect.soft(scan(page)).toHaveCount(0,{timeout:2000});
    expect.soft((await compare(page,sub.id)).status()).toBe(403);
  });
  const unknown=await request.post('/api/ai/detect',{data:{submissionId:sub.id,revision:1}});
  expect.soft([401,403]).toContain(unknown.status());
  await flags(['ai_evaluation'],async()=>{
    expect.soft((await compare(page,sub.id)).status()).toBe(403);
  });
  await flags(['plagiarism'],async()=>{
    for(const alias of ['lab-reader','lab-second','faculty-au']){
      const foreign=await browser.newPage();
      try {
        await signIn(foreign,alias,'/dashboard');
        const denied=await compare(foreign,sub.id);
        expect(denied.status()).toBe(403);
        expect(await denied.text()).not.toContain('sandstone');
      }finally{await foreign.close();}
    }
  });
  expect(await evidence(sub.id)).toEqual([]);
  expect(await recordWork(key)).toEqual(list);
});

test('comparison-review compare current submissions only, isolate a simulated interruption and invalidate on revision',async({login,page,request})=>{
  const name='Observe spring levels';
  const {key,sub,list}=await comparisonSetup(1603,name);
  await flags(['plagiarism','ai_evaluation'],async()=>{
    await login('lab-tutor',facultyPage);
    await select(page,name);
    const fail=await request.post('http://127.0.0.1:38524/simulation/fail-next',{
      headers:{authorization:'Bearer '+process.env.SKILLARC_SIMULATION_KEY},data:{kind:'comparison'},
    });
    expect(fail.ok()).toBe(true);
    await scan(page).click();
    await expect(page.getByText(/Comparison interrupted/)).toBeVisible();
    expect(await evidence(sub.id)).toEqual([]);
    await scan(page).click();
    const summary=page.getByText(/Highest text overlap: 100% across 1 other submission/);
    await expect(summary).toBeVisible();
    await expect(page.getByText(/does not establish misconduct/i)).toBeVisible();
    await expect(page.getByText(/simulation.*no work was sent/i)).toBeVisible();
    const saved=await evidence(sub.id);
    expect(saved).toMatchObject([{submission_id:sub.id,revision:1,plagiarism_rate:100,
      compared:1,ai_probability:null,status:'COMPARED'}]);
    expect(await recordWork(key)).toEqual(list);
    await page.reload();
    await select(page,name);
    await expect(summary).toBeVisible();
    await rerun(page).click();
    await expect(rerun(page)).toBeEnabled();
    const response=await compare(page,sub.id);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toContain('no-store');
    expect(await response.json()).toEqual({status:200,success:true,rate:100,compared:1,simulated:true});
    const unknown=await page.request.post('/api/ai/detect',{data:{text:'No raw processing'}});
    expect(unknown.status()).toBe(400);
    expect(await evidence(sub.id)).toEqual(saved);
    for(const alias of ['lab-reader','lab-second','faculty-au','lab-family','lab-partner','admin']){
      const actor=await asUser(alias);
      const readings=await actor.rpc('my_course_comparisons',{p_submissions:[sub.id]});
      expect(readings.error || !readings.data.length).toBeTruthy();
      const write=await actor.from('submission_verifications').insert({submission_id:sub.id,plagiarism_rate:30});
      expect(write.error).toBeTruthy();
    }
    await rows(work(await asUser('lab-partner'),key,'A different essay on forest paths.',1));
    await page.reload();
    await select(page,name);
    await expect(summary).toHaveCount(0);
    await expect(scan(page)).toBeVisible();
    await rows(work(await asUser('lab-reader'),key,'Original account of the river crossing.',1));
    const stale=await compare(page,sub.id);
    expect(stale.status()).toBe(409);
    await scan(page).click();
    await expect(page.getByText(/submission changed.*reload/i)).toBeVisible();
    expect(await evidence(sub.id)).toEqual(saved);
    await page.reload();
    await select(page,name);
    await scan(page).click();
    await expect(page.getByText(/Highest text overlap:/)).toBeVisible();
    expect((await evidence(sub.id)).map(r=>r.revision).sort()).toEqual([1,2]);
    await flags([],async()=>{
      const denied=await compare(page,sub.id,2);
      expect(denied.status()).toBe(403);
      await page.reload();
      await select(page,name);
      await expect(page.getByText(/Highest text overlap:/)).toHaveCount(0);
      await expect(rerun(page)).toHaveCount(0);
    });
  });
});

test('comparison-attachment compare a private text attachment, abstain with no peer and deny an unverified reference',async({login,page,browser})=>{
  const name='Silt samples';
  const {sub,answer,key}=await comparisonSetup(1604,name,false);
  await flags(['plagiarism'],async()=>{
    await login('lab-tutor',facultyPage);
    await select(page,name);
    await scan(page).click();
    await expect(page.getByText(/No other readable submissions/)).toBeVisible({timeout:4000});
    expect(await evidence(sub.id)).toEqual([]);
    const other=await browser.newPage();
    try{
      await signIn(other,'lab-partner',assignmentPage(key));
      const file=other.getByLabel('Attach your answer');
      await expect(file).toBeEnabled();
      const checked=other.waitForResponse(r=>r.url().endsWith('/api/storage/assignments') && r.request().method()==='POST');
      await file.setInputFiles({
        name:'samples.txt',mimeType:'text/plain',buffer:Buffer.from(answer),
      });
      expect((await checked).ok()).toBe(true);
      await expect(other.getByText(/storage:\/\/assignments.*samples\.txt/).first()).toBeVisible();
      await button(other,'Submit Solution').click();
      await expect(other.getByRole('button',{name:/Edit & Resubmit Solution/})).toBeVisible();
    }finally{await other.close();}
    await scan(page).click();
    await expect(page.getByText(/Highest text overlap: 100%/)).toBeVisible();
    const [stored]=await evidence(sub.id);
    const peer=(await recordWork(key)).find(s=>s.id!==sub.id);
    const db=fixtures();
    const checked=await rows(db.from('course_file_checks').delete()
      .eq('path',peer.file_url.slice('storage://assignments/'.length)).select('*'));
    expect(checked).toHaveLength(1);
    try{
      await rerun(page).click();
      await expect(page.getByText(/No other readable submissions/)).toBeVisible();
      await expect(page.getByText(/Highest text overlap:/)).toHaveCount(0);
      expect(await evidence(sub.id)).toEqual([stored]);
    }finally{await rows(db.from('course_file_checks').insert(checked));}
  });
});

test('coursework-active-draft an unfinished assessment protects the original questions and private answers',async()=>{
  const questions=[{q:'Choose a scale',options:['Small','Large'],answer:1}];
  const key=await task(1605,'Size of the model',{type:'Quiz',questions});
  const tutor=await asUser('lab-tutor'),reader=await asUser('lab-reader');
  const attempt=(action,extra={})=>reader.rpc('course_attempt',{p_assignment:key,p_subject:subject,p_action:action,...extra});
  const opened=await rows(attempt('start'));
  const saved=await rows(attempt('answers',{p_expected:opened.revision,p_answers:[1]}));
  const before=await record(key);
  for(const request of [tutor.from('assignments').update({questions:[{...questions[0],answer:0}]}),
    tutor.from('assignments').update({max_score:5}),tutor.from('assignments').delete()]){
    const changed=await request.eq('id',key).select('id');
    expect(changed.error || !changed.data.length).toBeTruthy();
    expect(await record(key)).toEqual(before);
  }
  expect(await rows(attempt('read'))).toMatchObject({revision:saved.revision,answers:[1]});
  expect(await recordWork(key)).toEqual([]);
});


test('coursework-guardian-notifications only active current guardians receive the assignment alert', async ({page,login}) => {
  const {db} = await course();
  const student = await person('lab-reader');
  const linked = await person('lab-family');
  const suspended = await person('unlinked');
  const edge = id(1680);
  const title = 'Synthetic worksheet for current guardians';
  const notice = 'New Assignment for Your Child';
  const emails = await rows(db.from('users').select('id,email').in('id',[linked,suspended]));
  const counts = async () => Object.fromEntries(await Promise.all(emails.map(async ({id,email}) => {
    const inbox = await rows(db.from('notifications').select('id,message').eq('user_id',id).eq('title',notice));
    const mail = (await messages(email)).filter(message => message.subject === notice + ' | SkillArc');
    return [id, {inbox,mail}];
  })));
  await rows(db.from('parent_student_relations').insert({id:edge,parent_id:suspended,student_id:student,relationship:'Guardian'}));
  try {
    await rows(db.from('users').update({is_active:false}).eq('id',suspended));
    const before = await counts();
    await login('lab-tutor',facultyPage);
    await open(page);
    await button(page,'Create Assignment').hover();
    await button(page,'Assignment').click();
    await titleField(page).fill(title);
    await page.getByPlaceholder(/Paste homework guidelines/).fill('Read the marking instructions.');
    await button(page,'Create coursework').click();
    await expect(titleField(page)).toHaveCount(0);
    const after = await counts();
    expect(after[linked].inbox).toHaveLength(before[linked].inbox.length+1);
    expect(after[linked].mail).toHaveLength(before[linked].mail.length+1);
    expect(after[suspended]).toEqual(before[suspended]);
    expect(JSON.stringify(after[linked])).not.toContain(title);
  } finally {
    await rows(db.from('assignments').delete().eq('title',title));
    await rows(db.from('parent_student_relations').delete().eq('id',edge));
    await rows(db.from('users').update({is_active:true}).eq('id',suspended));
  }
});

for(const [name,alias,n] of [['head-teaching-coursework','program-head',1606],['hod-teaching-coursework','hod',1607]]){
  test(name+' separate class assignment allows authorship until revoked',async({page,login})=>{
    const {db}=await course();
    const instructor=await asUser(alias);
    const {data:{user}}=await instructor.auth.getUser();
    const title='Scale readings by '+alias;
    const request={subject_id:subject,section_ids:[section],title,type:'Assignment',faculty_id:user.id,description:'Make a scale.'};
    const visible=()=>rows(db.from('assignments').select('id,faculty_id,section_ids').eq('title',title));
    const deny=async()=>{
      const pre=await visible();
      const result=await instructor.from('assignments').insert(request);
      expect(result.error).toBeTruthy();
      expect(await visible()).toEqual(pre);
    };
    await deny();
    const duties={id:id(n),faculty_id:user.id,section_id:section,subject_id:subject,institution_id:id(100),
      semester:1,academic_year:'2026-2027'};
    await rows(db.from('faculty_subjects').insert(duties));
    try{
      await login(alias,facultyPage);
      await open(page);
      await button(page,'Create Assignment').hover();
      await button(page,'Assignment').click();
      await titleField(page).fill(title);
      await page.getByPlaceholder(/Paste homework guidelines/).fill(request.description);
      await button(page,'Create coursework').click();
      await expect(titleField(page)).toHaveCount(0,{timeout:5000});
      const created=await visible();
      expect(created).toMatchObject([{faculty_id:user.id,section_ids:[section]}]);
      await page.reload();
      await open(page);
      await edit(page,title);
      const file=page.getByLabel('Attach a course file');
      await expect(file).toBeEnabled();
      await file.setInputFiles({name:'map.txt',mimeType:'text/plain',buffer:Buffer.from('Map note from '+alias)});
      await expect(page.getByText('map.txt',{exact:true})).toBeVisible({timeout:5000});
      await save(page,title+' revised');
      await expect(titleField(page)).toHaveCount(0);
      const taskId=created[0].id;
      const revised=await record(taskId);
      expect(revised[0].title).toBe(title+' revised');
      const ref=revised[0].files[0];
      expect(ref.startsWith('storage://assignments/faculty-'+user.id+'/')).toBe(true);
      const path=ref.slice('storage://assignments/'.length);
      const download=await page.request.get('/api/storage/assignments?path='+encodeURIComponent(path));
      expect(download.status()).toBe(200);
      expect(await download.text()).toBe('Map note from '+alias);
      await rows(db.from('faculty_subjects').delete().eq('id',duties.id));
      await deny();
      const revoked=await instructor.storage.from('assignments')
        .upload('faculty-'+user.id+'/unassigned.txt',Buffer.from('No active teaching'),{contentType:'text/plain'});
      expect(revoked.error).toBeTruthy();
      expect((await page.request.post('/api/storage/assignments',{data:{path}})).status()).toBe(404);
      const result=await instructor.from('assignments').update({title:'Obsolete role'}).eq('id',taskId).select('id');
      expect(result.error || !result.data.length).toBeTruthy();
      expect(await record(taskId)).toEqual(revised);
    }finally{await rows(db.from('faculty_subjects').delete().eq('id',duties.id));}
  });
}
