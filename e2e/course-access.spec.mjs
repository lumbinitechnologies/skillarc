import { test, expect, signIn } from './roles.mjs';
import { asUser, rows } from './local.mjs';
import { fixtureId as id } from '../scripts/fixtures/academic.mjs';
import { course, task, resource, subject, section, facultyPage, studentPage, assignmentPage } from './course.mjs';

const button = (page,name) => page.getByRole('button',{name,exact:true});
const open = (page,name) => button(page,name).click();
const resolve = (page,url) => page.request.get(url,{maxRedirects:0});
async function ticket(page,url) {
  const link = await resolve(page,url);
  expect(link.status()).toBe(302);
  expect(link.headers()['cache-control']).toMatch(/no-store/);
  expect(link.headers()['referrer-policy']).toBe('no-referrer');
  const location = new URL(link.headers().location,page.url());
  // Only ever follow a loopback target. Never log private links.
  expect(location.origin).toBe(new URL(page.url()).origin);
  expect(location.pathname).toBe('/api/storage/assignments');
  expect(location.searchParams.has('ticket')).toBe(true);
  expect(location.searchParams.has('path')).toBe(false);
  return location.href;
}
async function received(page,url,bytes) {
  const result = await resolve(page,await ticket(page,url));
  expect(result.status()).toBe(200);
  expect((await result.body()).equals(bytes)).toBe(true);
}
async function denied(page,url,privateBytes) {
  const res = await resolve(page,url);
  expect(res.status()).toBe(404);
  expect(res.headers().location).toBeUndefined();
  expect(res.headers()['cache-control']).toMatch(/no-store/);
  if (privateBytes) expect((await res.body()).includes(privateBytes)).toBe(false);
}
const record = (client,key) => rows(client.from('assignments').select('id,title,description,files,section_ids').eq('id',key));
const post = (client,key) => rows(client.from('subject_announcements').select('id,description,section_ids,faculty_id').eq('id',key));

test('faculty-publish-material publish, replace and retire section material and syllabus', async ({page,login,browser})=>{
  const { db,teacher } = await course();
  const reader = await browser.newPage();
  const visitor = await browser.newPage();
  const name = 'Practical field notes';
  const revised = name+' revised';
  const title = page.getByPlaceholder(/Worksheet 1/);
  const file = page.getByLabel('Attach a course file');
  const upload = async (name,bytes)=>{
    await file.setInputFiles({name,mimeType:'text/plain',buffer:bytes});
    await expect(page.getByText(name,{exact:true})).toBeVisible();
  };
  const studentView = async (label,filename,expected)=>{
    await reader.goto(studentPage);
    await open(reader,'Modules');
    await reader.getByRole('link',{name:new RegExp(label)}).click();
    const link = reader.getByRole('link',{name:new RegExp(filename)});
    await expect(link).toBeVisible();
    const href = await link.getAttribute('href');
    expect(href).toMatch(/^\/api\/storage\/assignments\?/);
    await received(reader,href,expected);
    return href;
  };
  try {
    await login('lab-tutor',facultyPage);
    await open(page,'Modules');
    await open(page,'Add Module');
    await title.fill(name);
    await open(page,'Create coursework');
    await expect(page.getByText(/Please provide resource details/)).toBeVisible();
    const first = Buffer.from('Observe the tide at noon.');
    await upload('tide.txt',first);
    await open(page,'Create coursework');
    await expect(title).toHaveCount(0);
    const initial = await rows(db.from('assignments').select('id,files,section_ids,faculty_id,type')
      .eq('subject_id',subject).eq('title',name).single());
    expect(initial).toMatchObject({section_ids:[section],faculty_id:teacher,type:'Material'});
    expect(initial.files).toHaveLength(1);
    await signIn(reader,'lab-reader');
    const old = await studentView(name,'tide.txt',first);
    await signIn(visitor,'lab-visitor',studentPage);
    await open(visitor,'Modules');
    await expect(visitor.getByText('No modules available')).toBeVisible();
    await denied(visitor,old);
    await page.reload();
    await open(page,'Modules');
    await open(page,'Edit');
    await title.fill(revised);
    await expect(button(page,'Remove tide.txt')).toBeVisible({timeout:2000});
    await open(page,'Remove tide.txt');
    const next = Buffer.from('Observe the tide in the evening.');
    await upload('evening.txt',next);
    await open(page,'Update coursework');
    await expect(title).toHaveCount(0);
    const [updated] = await record(db,initial.id);
    expect(updated).toMatchObject({title:revised,section_ids:[section]});
    expect(updated.files).toHaveLength(1);
    expect(updated.files).not.toEqual(initial.files);
    await denied(reader,old);
    const current = await studentView(revised,'evening.txt',next);
    await page.reload();
    await open(page,'Modules');
    page.once('dialog', d=>d.accept());
    await open(page,'Delete '+revised);
    await expect.poll(()=>record(db,initial.id)).toEqual([]);
    await denied(reader,current);
    await open(page,'Syllabus');
    await open(page,'Add Syllabus');
    await title.fill('Observation schedule');
    await page.getByPlaceholder(/Paste syllabus/).fill('Tides and weather over three days');
    await open(page,'Create coursework');
    await expect(title).toHaveCount(0);
    await reader.goto(studentPage);
    await open(reader,'Syllabus');
    await reader.getByRole('link',{name:/Observation schedule/}).click();
    await expect(reader.getByText('Tides and weather over three days',{exact:true}).first()).toBeVisible();
    await visitor.reload();
    await open(visitor,'Syllabus');
    await expect(visitor.getByText('No syllabus posts yet')).toBeVisible();
  } finally { await Promise.all([reader.close(),visitor.close()]); }
});

test('student-download-resources reject old links, private storage and another section after enrolment changes', async ({
  page,login,browser,
})=>{
  const {db,key,url,bytes,path} = await resource(1520);
  const reader = await asUser('lab-reader');
  const staff = await asUser('lab-second');
  const peer = await browser.newPage();
  try {
    await login('lab-reader',assignmentPage(key));
    await expect(page.getByRole('link',{name:/field-1520/})).toHaveAttribute('href',url);
    await received(page,url,bytes);
    expect((await reader.storage.from('assignments').download(path)).error).toBeTruthy();
    await signIn(peer,'lab-visitor',assignmentPage(key));
    await denied(peer,url);
    await expect(peer.getByText('Archive 1520',{exact:true})).toHaveCount(0);
    expect.soft(await record(staff,key)).toEqual([]);
    const outstanding = await ticket(page,url);
    await rows(db.from('enrolment_units').update({status:'WITHDRAWN'}).eq('id',id(1510)).select().single());
    expect(await record(reader,key)).toEqual([]);
    await denied(page,url);
    await denied(page,outstanding,bytes);
    await page.reload();
    await expect(page.getByRole('link',{name:/field-1520/})).toHaveCount(0);
  } finally {
    await peer.close();
    await rows(db.from('enrolment_units').update({status:'ACTIVE'}).eq('id',id(1510)));
  }
});

test('shared-private-file-expiry only the active requesting user can redeem a current link once', async ({
  page,login,browser,
})=>{
  const {db,url,bytes} = await resource(1521);
  await login('lab-reader');
  const other = await browser.newPage();
  try {
    await signIn(other,'lab-partner');
    const link = await ticket(page,url);
    await denied(other,link,bytes);
    const [a,b] = await Promise.all([resolve(page,link),resolve(page,link)]);
    expect([a.status(),b.status()].sort()).toEqual([200,404]);
    expect((await (a.ok()?a:b).body()).equals(bytes)).toBe(true);
    await denied(page,link);
    const expired = await ticket(page,url);
    // Change only the disposable fixture clock on this one issued record.
    const key = new URL(expired).searchParams.get('ticket');
    const duration = await rows(db.from('private_file_tickets').select('expires_at').eq('id',key).single());
    expect(Date.parse(duration.expires_at)).toBeGreaterThan(Date.now());
    expect(Date.parse(duration.expires_at)-Date.now()).toBeLessThanOrEqual(121000);
    await denied(page,expired+'&path=elsewhere');
    await rows(db.from('private_file_tickets').update({expires_at:new Date(Date.now()-10_000).toISOString()})
      .eq('id',key).select('id').single());
    await denied(page,expired,bytes);
    const expiredRecord = await rows(db.from('private_file_tickets').select('expires_at').eq('id',key).single());
    expect(Date.parse(expiredRecord.expires_at)).toBeLessThan(Date.now());
    await received(page,url,bytes);
  } finally { await other.close(); }
});

test('course-announcements teach one section, receive replies and remove only the intended item', async ({
  page,login,browser,
})=>{
  const {db,reader,teacher,visitor} = await course();
  const student = await browser.newPage();
  const message = 'Wednesday fieldwork starts at the east entrance.';
  const answer = 'I will bring the gauges.';
  const otherTeacher = await asUser('lab-second');
  const outsider = await asUser('lab-visitor');
  const user = await asUser('lab-reader');
  const replyRows = (client,key) => rows(client.from('announcement_replies').select('author_id,message,author_role').eq('post_id',key));
  try {
    await login('lab-tutor',facultyPage);
    await open(page,'Stream');
    const postButton = button(page,'Post Announcement');
    await expect(postButton).toBeDisabled();
    await page.getByPlaceholder(/Share an update/).fill('  '+message+' ');
    await postButton.click();
    await expect(page.getByPlaceholder(/Share an update/)).toHaveValue('');
    await expect(page.getByText(message,{exact:true})).toBeVisible();
    const {id:key} = await rows(db.from('subject_announcements').select('id')
      .eq('subject_id',subject).eq('description',message).single());
    expect(await post(db,key)).toEqual([{id:key,section_ids:[section],description:message,faculty_id:teacher}]);
    // Course streams are served by authenticated server actions only.
    expect((await user.from('subject_announcements').select('id').eq('id',key)).error?.code).toBe('42501');
    await signIn(student,'lab-reader',studentPage);
    await open(student,'Feed');
    await expect(student.getByText(message,{exact:true})).toBeVisible();
    await student.getByPlaceholder(/Write a reply/).fill(answer);
    await open(student,'Reply');
    await expect(student.getByPlaceholder(/Write a reply/)).toHaveValue('');
    await expect(student.getByText(answer,{exact:true})).toBeVisible();
    const replies = [{author_id:reader,author_role:'STUDENT',message:answer}];
    expect(await replyRows(db,key)).toEqual(replies);
    for(const client of [otherTeacher,outsider,await asUser('student-au')]){
      expect((await client.from('subject_announcements').select('id').eq('id',key)).error?.code).toBe('42501');
      expect((await client.from('announcement_replies').select('id').eq('post_id',key)).error?.code).toBe('42501');
    }
    expect((await outsider.from('announcement_replies').insert({post_id:key,author_id:visitor,
      author_role:'STUDENT',message:'Outside section'})).error).toBeTruthy();
    expect(await replyRows(db,key)).toEqual(replies);
    await page.reload();
    await open(page,'Stream');
    await expect.soft(page.getByText(answer,{exact:true})).toBeVisible({timeout:2000});
    // Deliberately use the same UUID in independent tables to detect a
    // misrouted delete without touching anyone else's work.
    await rows(db.from('assignments').insert({id:key,subject_id:subject,faculty_id:teacher,section_ids:[section],
      type:'Assignment',title:'Keep this coursework',description:'Unrelated to the notice'}));
    const before = await record(db,key);
    const accepted = page.waitForEvent('dialog').then(async dialog=>{
      const text=dialog.message();
      await dialog.accept();
      return text;
    });
    await open(page,'Delete');
    expect.soft(await accepted).toMatch(/announcement/i);
    await expect.poll(()=>post(db,key),{timeout:2500}).toEqual([]);
    expect(await record(db,key)).toEqual(before);
    expect(await replyRows(db,key)).toEqual([]);
    await student.reload();
    await open(student,'Feed');
    await expect(student.getByText(message,{exact:true})).toHaveCount(0);
  } finally { await student.close(); }
});

test('course-announcement-audience active section only, including removal from an open feed', async ({
  page,login,browser,
})=>{
  const {db,teacher} = await course();
  const key = id(1522), message='Morning instruments handover.';
  await rows(db.from('subject_announcements').insert({id:key,subject_id:subject,faculty_id:teacher,
    section_ids:[section],title:'Instruments',description:message}));
  const outsider = await browser.newPage();
  try {
    await login('lab-reader',studentPage);
    await open(page,'Feed');
    await expect(page.getByText(message,{exact:true})).toBeVisible();
    await signIn(outsider,'lab-visitor',studentPage);
    await open(outsider,'Feed');
    await expect.soft(outsider.getByText(message,{exact:true})).toHaveCount(0,{timeout:1500});
    await rows(db.from('enrolment_units').update({status:'WITHDRAWN'}).eq('id',id(1510)).select().single());
    await page.getByPlaceholder(/Write a reply/).first().fill('This reply must not be saved.');
    await button(page,'Reply').first().click();
    await expect.soft(page.getByText(/Error sending reply/)).toBeVisible({timeout:3000});
    expect(await rows(db.from('announcement_replies').select('id').eq('post_id',key))).toEqual([]);
    await page.reload();
    await expect(page.getByText(message,{exact:true})).toHaveCount(0);
    const direct = await asUser('lab-reader');
    expect((await direct.from('subject_announcements').select('id').eq('id',key)).error?.code).toBe('42501');
    expect((await post(db,key))[0].description).toBe(message);
  } finally {
    await outsider.close();
    await rows(db.from('enrolment_units').update({status:'ACTIVE'}).eq('id',id(1510)));
  }
});

test('course-assignment-retention reject removal of submitted work including a direct request', async ({page,login})=>{
  const key=await task(1523,'Protected worksheet');
  const {db,reader}=await course();
  const submission = {assignment_id:key,student_id:reader,code_content:'Preserve this answer',status:'pending'};
  await rows(db.from('submissions').insert(submission));
  const work = ()=>rows(db.from('submissions').select('*').eq('assignment_id',key));
  const initial=await work();
  const assignment=await record(db,key);
  await login('lab-tutor',facultyPage);
  await open(page,'Assignments');
  await expect(page.getByText('Protected worksheet',{exact:true})).toBeVisible();
  const row = page.locator('div').filter({has:page.getByRole('heading',{name:'Protected worksheet'})})
    .filter({has:page.getByTitle('Delete',{exact:true})}).last();
  const remove = row.getByTitle('Delete',{exact:true});
  await expect(remove).toBeVisible();
  await expect.soft(remove).toBeDisabled({timeout:1200});
  if (await remove.isEnabled()) {
    page.once('dialog',d=>d.accept());
    const response = page.waitForResponse(r=>r.request().method()==='POST' && r.url().includes(facultyPage));
    await remove.click();
    await response;
    expect.soft(await work()).toEqual(initial);
  }
  const teacher = await asUser('lab-tutor');
  const result = await teacher.from('assignments').delete().eq('id',key).select('id');
  expect(result.error || !result.data.length).toBeTruthy();
  expect(await record(db,key)).toEqual(assignment);
  expect(await work()).toEqual(initial);
});

test('course-file-validation reject unsupported content and cross-owner references before publication',async ({page,login})=>{
  const {db,teacher,other}=await course();
  const title='Restricted reference';
  const target=async()=>rows(db.from('assignments').select('id').eq('title',title));
  const direct=await asUser('lab-tutor');
  const path='faculty-'+other+'/observations.txt';
  await rows(db.storage.from('assignments').upload(path,Buffer.from('Section two only'),{contentType:'text/plain'}));
  const change={subject_id:subject,section_ids:[section],faculty_id:teacher,title,type:'Material'};
  for (const file of ['storage://assignments/'+path,'storage://assignments/faculty-'+teacher+'/missing.txt']){
    const res=await direct.from('assignments').insert({...change,files:[file]}).select('id');
    expect.soft(res.error).toBeTruthy();
  }
  expect.soft(await target()).toEqual([]);
  await login('lab-tutor',facultyPage);
  await open(page,'Modules');
  await open(page,'Add Module');
  await page.getByPlaceholder(/Worksheet 1/).fill(title);
  const file=page.getByLabel('Attach a course file');
  const check = '/api/storage/assignments';
  expect((await page.request.post(check,{data:{path}})).status()).toBe(404);
  expect(await rows(db.from('course_file_checks').select('path').eq('path',path))).toEqual([]);
  for(const [name,mimeType,body] of [
    ['empty.txt','text/plain',''],['wrong.pdf','application/pdf','This is not a PDF'],
    ['script.html','text/html','<p>sample</p>'],
  ]) {
    const response = body ? page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith(check)) : null;
    await file.setInputFiles({name,mimeType,buffer:Buffer.from(body)});
    if (response) expect((await response).status()).toBe(415);
    const error=page.getByRole('alert').filter({hasText:body?/format|content|type/i:/empty/i});
    await expect(error).toBeVisible();
    await expect(page.getByText(name,{exact:true})).toHaveCount(0);
    await open(page,'Dismiss error');
    await expect(error).toHaveCount(0);
  }
  expect(await target()).toEqual([]);
});
