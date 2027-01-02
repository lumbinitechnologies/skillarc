import { test, expect, signIn } from './roles.mjs';
import { asUser, fixtures, rows } from './local.mjs';
import { messages } from './mail.mjs';
import { fixtureId as id } from '../scripts/fixtures/academic.mjs';
import { task, course, subject, facultyPage, assignmentPage, person } from './course.mjs';

const answer = page => page.getByPlaceholder('Type your answer here...');
const submit = page => page.getByRole('button',{name:'Submit Solution',exact:true});
const edit = page => page.getByRole('button',{name:/Edit & Resubmit Solution/});
const read = (key,student) => rows(fixtures().from('submissions').select('*').eq('assignment_id',key).eq('student_id',student));
const work = (client,key,text,revision=0) => client.rpc('submit_coursework',{
  p_assignment:key,p_subject:subject,p_revision:revision,p_content:text,p_language:'text',
});
const previous = (client,key) => client.rpc('submission_versions',{p_submission:key});

test('faculty-review-submissions compare both versions and evaluate only the intended student and version',async ({
  page,login,browser,
})=>{
  const name='Harbour study';
  const key=await task(1550,name);
  const {db,teacher,reader,partner}=await course();
  const teacherEmail='lab-tutor@skillarc-fixtures.invalid';
  const notification=()=>rows(db.from('notifications').select('id,link').eq('user_id',teacher)
    .eq('title','New submission received').like('message','%'+name+'%'));
  const delivered=async()=>(await messages(teacherEmail)).filter(mail=>mail.subject==='New submission received | SkillArc'
    && (mail.html ?? mail.text ?? '').includes(name));
  const override=db.from('notification_preferences');
  const [settings]=await rows(override.select('user_id,category,email_enabled,push_enabled')
    .eq('user_id',teacher).eq('category','submissions'));
  const setChannels=(enabled)=>rows(db.from('notification_preferences').upsert({
    user_id:teacher,category:'submissions',email_enabled:enabled,push_enabled:enabled,
  },{onConflict:'user_id,category'}));
  const staff=await browser.newPage();
  const peer=await browser.newPage();
  const first='Walk along the southern bank.';
  const second='Take the ferry upriver.';
  const separate='Follow the signs to the pier.';
  try {
    await setChannels(true);
    const beforeDelivery=(await delivered()).length;
    await login('lab-reader',assignmentPage(key));
    await answer(page).fill(first);
    await submit(page).click();
    await expect(edit(page)).toBeVisible();
    await expect.poll(async()=>(await notification()).map(item=>item.link)).toEqual([facultyPage]);
    await expect.poll(async()=>(await delivered()).length).toBe(beforeDelivery+1);
    await setChannels(false);
    await page.reload();
    await expect(page.getByText(first,{exact:true})).toBeVisible();
    const [original]=await read(key,reader);
    await signIn(peer,'lab-partner',assignmentPage(key));
    await answer(peer).fill(separate);
    await submit(peer).click();
    await expect(edit(peer)).toBeVisible();
    const before=await read(key,partner);
    await signIn(staff,'lab-tutor',facultyPage);
    const selectReader=async()=>{
      await staff.getByRole('button',{name:'Evaluation',exact:true}).click();
      await staff.getByRole('heading',{name,exact:true}).click();
      await staff.getByText(/\d+\. \[Synthetic\] lab-reader/).click();
    };
    await selectReader();
    await expect(staff.getByText(first,{exact:true})).toBeVisible();
    await edit(page).click();
    await expect.soft(answer(page)).toHaveValue(first,{timeout:2000});
    await answer(page).fill(second);
    await submit(page).click();
    await expect(edit(page)).toBeVisible();
    await page.reload();
    await expect(page.getByText(second,{exact:true})).toBeVisible();
    await expect(page.getByText(first,{exact:true})).toHaveCount(0);
    const latest=await read(key,reader);
    expect(latest).toHaveLength(1);
    expect(latest[0]).toMatchObject({id:original.id,code_content:second});
    await staff.getByPlaceholder('Score',{exact:true}).fill('15');
    await staff.getByRole('button',{name:/Save (Grade|draft)/i}).click();
    await expect.soft(staff.getByText(/submission changed|reload.*version/i).first()).toBeVisible({timeout:3000});
    expect.soft(await read(key,reader)).toEqual(latest);
    expect(await read(key,partner)).toEqual(before);
    await staff.reload();
    await selectReader();
    await expect(staff.getByText(second,{exact:true}).first()).toBeVisible();
    await staff.getByText('Submission history',{exact:true}).click();
    await expect(staff.getByText(first,{exact:true})).toBeVisible();
    await expect(staff.getByText(separate,{exact:true})).toHaveCount(0);
    const snapshots=await rows(previous(await asUser('lab-tutor'),original.id));
    expect(snapshots.map(row=>[row.revision,row.code_content])).toEqual([[2,second],[1,first]]);
    for(const name of ['lab-visitor','lab-second','lab-partner','unassigned','faculty-au']){
      const result=await previous(await asUser(name),original.id);
      expect(result.error || result.data.length===0).toBeTruthy();
    }
    await staff.getByPlaceholder('Score',{exact:true}).fill('74');
    await staff.getByRole('button',{name:/Save draft/i}).click();
    await expect(staff.getByText(/Draft saved/i).first()).toBeVisible();
    expect(await read(key,partner)).toEqual(before);
    expect((await read(key,reader))[0]).toMatchObject({revision:2,grade:null,feedback:null});
    expect(await notification()).toHaveLength(1);
    expect(await delivered()).toHaveLength(beforeDelivery+1);
  } finally {
    if(settings) await rows(db.from('notification_preferences').upsert(settings,{onConflict:'user_id,category'}));
    else await rows(db.from('notification_preferences').delete().eq('user_id',teacher).eq('category','submissions'));
    await Promise.all([staff.close(),peer.close()]);
  }
});

test('submission-conflicts simultaneous first attempts, stale changes, duplicate content and revocation',async ()=>{
  const key=await task(1551,'Duplicate study');
  const {db,reader}=await course();
  const a=await asUser('lab-reader'), b=await asUser('lab-reader');
  const first=await Promise.all([work(a,key,'North'),work(b,key,'East')]);
  expect(first.filter(r=>!r.error)).toHaveLength(1);
  expect(first.filter(r=>r.error)).toHaveLength(1);
  const initial=await read(key,reader);
  expect(initial).toHaveLength(1);
  const {id:submission,code_content}=initial[0];
  expect(initial[0].revision).toBe(1);
  expect((await work(a,key,code_content,1)).error).toBeTruthy();
  expect(await read(key,reader)).toEqual(initial);
  const competing=await Promise.all([work(a,key,'West',1),work(b,key,'South',1)]);
  expect(competing.filter(r=>!r.error)).toHaveLength(1);
  expect(competing.filter(r=>r.error)).toHaveLength(1);
  const saved=await read(key,reader);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({id:submission,revision:2,grade:null,feedback:null});
  const list=await rows(previous(a,submission));
  expect(list.map(row=>row.code_content)).toEqual([saved[0].code_content,code_content]);
  expect((await work(a,key,'Stale',1)).error).toBeTruthy();
  expect((await a.from('submissions').update({code_content:'Lost update'}).eq('id',submission)).error).toBeTruthy();
  expect((await a.from('submissions').insert({assignment_id:key,student_id:reader,status:'pending',code_content:'Duplicate'})).error).toBeTruthy();
  expect((await work(await asUser('lab-visitor'),key,'Wrong section')).error).toBeTruthy();
  expect((await work(await asUser('lab-tutor'),key,'Wrong role')).error).toBeTruthy();
  await rows(db.from('enrolment_units').update({status:'WITHDRAWN'}).eq('id',id(1510)).select().single());
  try {
    expect((await work(a,key,'Revoked',2)).error).toBeTruthy();
    const result=await previous(a,submission);
    expect(result.error || result.data.length===0).toBeTruthy();
    expect(await read(key,reader)).toEqual(saved);
  } finally { await rows(db.from('enrolment_units').update({status:'ACTIVE'}).eq('id',id(1510))); }
});

test('submission-deadlines refuse late and empty work, including a page opened before closure',async ({page,login})=>{
  const key=await task(1552,'Tidal clock');
  const reader=await person('lab-reader');
  const client=await asUser('lab-reader');
  const db=fixtures();
  const raw=(content)=>client.from('submissions').insert({student_id:reader,assignment_id:key,code_content:content,status:'pending'});
  await login('lab-reader',assignmentPage(key));
  await answer(page).fill('This tab is still open.');
  const past=new Date(Date.now()-120_000).toISOString();
  await rows(db.from('assignments').update({due_at:past,due_date:past}).eq('id',key).select('id').single());
  await submit(page).click();
  await expect(page.getByText(/Submissions are closed/)).toBeVisible();
  expect(await read(key,reader)).toEqual([]);
  expect((await raw('Late arrival')).error).toBeTruthy();
  expect((await work(client,key,'After closure')).error).toBeTruthy();
  await page.reload();
  await expect(page.getByRole('button',{name:/Submissions Closed/})).toBeDisabled();
  await rows(db.from('assignments').update({due_at:null,due_date:null}).eq('id',key).select('id').single());
  expect((await raw('  ')).error).toBeTruthy();
  expect((await work(client,key,'  ')).error).toBeTruthy();
  expect(await read(key,reader)).toEqual([]);
  await page.reload();
  await answer(page).fill('Before the next deadline.');
  await submit(page).click();
  await expect(edit(page)).toBeVisible();
  expect(await read(key,reader)).toMatchObject([{code_content:'Before the next deadline.',revision:1}]);
});

test('submission-file-history replacement retains earlier bytes for current reviewers only',async ({
  page,browser,login,
})=>{
  const title='Paired logbooks';
  const key=await task(1572,title);
  const {db,reader}=await course();
  const faculty=await browser.newPage();
  const outsider=await browser.newPage();
  const instructor=await asUser('lab-tutor');
  const upload=async n=>{
    const name='logbook'+n+'.txt';
    await expect(page.getByLabel('Attach your answer')).toBeEnabled();
    const checked=page.waitForResponse(r=>r.url().endsWith('/api/storage/assignments') && r.request().method()==='POST');
    await page.getByLabel('Attach your answer').setInputFiles({
      name,mimeType:'text/plain',buffer:Buffer.from('Field report version '+n),
    });
    expect((await checked).ok()).toBe(true);
    await expect(page.getByText(new RegExp('storage://assignments.*'+name)).first()).toBeVisible();
    await submit(page).click();
    await expect(edit(page)).toBeVisible();
    await page.reload();
    return page.getByRole('link',{name:'View Attached File'}).getAttribute('href');
  };
  const readFile=async (tab,path,version)=>{
    const response=await tab.request.get(path);
    expect(response.status()).toBe(200);
    expect((await response.body()).toString()).toBe('Field report version '+version);
  };
  const forbidden=async(tab,path)=>{
    const denied=await tab.request.get(path,{maxRedirects:0});
    expect(denied.status()).toBe(404);
    expect(denied.headers().location).toBeUndefined();
  };
  try {
    await login('lab-reader',assignmentPage(key));
    await submit(page).click();
    await expect(page.getByText(/Please provide a text response/)).toBeVisible();
    const oldPath=await upload(1);
    await readFile(page,oldPath,1);
    const [first]=await read(key,reader);
    const assessment={kind:'submission',target_id:first.id,student_id:reader,work_revision:1};
    await rows(instructor.rpc('change_academic_results',{p_changes:[{
      ...assessment,action:'draft',expected:0,score:48,feedback:'See the first logbook.',
    }]}));
    await rows(instructor.rpc('change_academic_results',{p_changes:[{
      ...assessment,action:'publish',expected:1,
    }]}));
    await edit(page).click();
    const newPath=await upload(2);
    expect(newPath).not.toBe(oldPath);
    await readFile(page,newPath,2);
    await expect.soft(page.getByText(/Published for version 1/)).toBeVisible({timeout:2000});
    await signIn(faculty,'lab-tutor',facultyPage);
    await faculty.getByRole('button',{name:'Evaluation',exact:true}).click();
    await faculty.getByRole('heading',{name:title,exact:true}).click();
    await expect(faculty.getByPlaceholder('Score',{exact:true})).toHaveValue('');
    await faculty.getByText('Submission history',{exact:true}).click();
    await expect(faculty.getByRole('link',{name:'Download version 1'})).toHaveAttribute('href',oldPath);
    await readFile(faculty,oldPath,1);
    await readFile(faculty,newPath,2);
    await readFile(page,oldPath,1);
    await signIn(outsider,'lab-second');
    await forbidden(outsider,oldPath);
    const issued=await faculty.request.get(oldPath,{maxRedirects:0});
    expect(issued.status()).toBe(302);
    const pending=new URL(issued.headers().location,faculty.url()).href;
    await rows(db.from('faculty_subjects').delete().eq('id',id(1504)).select().single());
    await forbidden(faculty,pending);
    await forbidden(faculty,oldPath);
    await forbidden(faculty,newPath);
    await readFile(page,oldPath,1);
    expect((await read(key,reader))[0]).toMatchObject({revision:2,grade:48,published_revision:1});
  }finally{
    await Promise.all([faculty.close(),outsider.close()]);
    await course();
  }
});
