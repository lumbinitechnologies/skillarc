import { test, expect, signIn } from './roles.mjs';
import { asUser, fixtures, rows } from './local.mjs';
import { fixtureId as id } from '../scripts/fixtures/academic.mjs';
import { person } from './course.mjs';
import { randomUUID } from 'node:crypto';

const campus=id(100), company=id(830);
const endpoint='/api/dashboard/placements';
const files='/api/storage/resumes';
const studentPage='/dashboard/student/placements';
const office='/dashboard/institution-admin/placements';
const adminPage='/dashboard/org-admin/placements';
const superPage='/dashboard/super-admin/placements';
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const pdf=value=>({name:value+'.pdf',mimeType:'application/pdf',
  buffer:Buffer.from('%PDF-1.4\n% Synthetic résumé '+value+'\n%%EOF\n')});
const board=async page=>{
  const response=await page.request.get(endpoint);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-store');
  return response.json();
};
const post=(page,params)=>page.request.post(endpoint,{data:{request:randomUUID(),...params}});
const mutate=async(page,params)=>{
  const res=await post(page,params);
  expect(res.status()).toBe(200);
  return res.json();
};
const upload=(page,file,revision=0)=>page.request.post(files,{multipart:{file,revision:String(revision)}});
const raw=(page,path)=>page.request.get(path,{maxRedirects:0});
const pathFor=name=>files+'?path='+encodeURIComponent(name);
const ticket=async(page,path)=>{
  const res=await raw(page,path);
  expect(res.status()).toBe(302);
  const next=new URL(res.headers().location,page.url());
  expect(next.origin).toBe(new URL(page.url()).origin);
  expect(next.pathname).toBe(files);
  expect(next.searchParams.has('ticket')).toBe(true);
  expect(next.searchParams.has('path')).toBe(false);
  return next.href;
};
const checkBytes=async(page,url,expected)=>{
  const bytes=await raw(page,url);
  expect(bytes.status()).toBe(200);
  expect(bytes.headers()['cache-control']).toContain('no-store');
  expect(bytes.headers()['content-disposition']).toMatch(/^attachment/);
  expect((await bytes.body()).equals(expected.buffer)).toBe(true);
};
const denied=async(page,url)=>expect((await raw(page,url)).status()).toBe(404);
const read=(db,postId)=>rows(db.from('applications').select('*').eq('job_post_id',postId).order('id'));
const card=(page,title)=>page.getByRole('article').filter({hasText:title});
const openStudent=async(page)=>{
  await button(page,'Placement Drives').click();
  await expect(page.getByLabel('Choose résumé')).toBeEnabled();
};
async function fixture(alias,n,changes={}){
  const db=fixtures(),owner=await person(alias);
  await rows(db.from('programs').upsert({id:id(1815),institution_id:campus,organization_id:id(1),
    department_id:id(101),name:'Career practice'}));
  await rows(db.from('sections').upsert({id:id(1816),institution_id:campus,program_id:id(1815),
    semester:1,name:'Careers lab'}));
  await rows(db.from('students').upsert({
    id:owner,institution_id:campus,program_id:id(1815),semester:1,section_id:id(1816),registration_number:'JOBS-'+n,
  }));
  const job=id(n);
  const title='Training opening '+n;
  await rows(db.from('job_posts').insert({id:job,title,institution_id:campus,company_id:company,
    deadline:'2099-07-01',description:'No placement fee',...changes}));
  return {db,owner,job,title};
}
const save=async(page,file,revision=0)=>{
  const res=await upload(page,file,revision);
  expect(res.status()).toBe(200);
  const current=(await board(page)).profile;
  expect(current.name).toBe(file.name);
  return current;
};
const apply=(job,doc)=>({action:'apply',post:job,version:1,document:doc.id});
const handle=(key,action='claim',version=1)=>({action,application:key,version});

test('student-placements-and-r-sum- store a verified résumé, replace it and preserve the submitted version',async({page,login,browser})=>{
  const {db,owner,job,title}=await fixture('jobs-applicant',1800);
  const first=pdf('synthetic-one'),replacement=pdf('synthetic-two');
  await login('jobs-applicant',studentPage);
  await openStudent(page);
  const current=card(page,title);
  const submit=button(current,'Apply');
  await expect(current).not.toContainText(/CGPA|SGPA|ineligible/i);
  await expect(submit).toBeDisabled();
  const input=page.getByLabel('Choose résumé');
  const put=async file=>{
    const result=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith(files));
    await input.setInputFiles(file);
    expect((await result).status()).toBe(200);
    await expect(page.getByRole('link',{name:'Download '+file.name})).toBeVisible();
  };
  await put(first);
  const profile=(await board(page)).profile;
  expect(profile).toMatchObject({revision:1,name:first.name});
  await submit.click();
  const prompt=page.getByRole('dialog',{name:'Submit application'});
  await expect(prompt).toContainText(first.name);
  await button(prompt,'Cancel').click();
  expect(await read(db,job)).toEqual([]);
  await submit.click();
  await button(prompt,'Submit application').click();
  await expect(current).toContainText('Applied');
  const posted=await read(db,job);
  expect(posted).toMatchObject([{student_id:owner,status:'APPLIED'}]);
  expect(posted[0].resume_url).toBe('storage://resumes/'+profile.path);
  await put(replacement);
  expect((await upload(page,pdf('stale'),1)).status()).toBe(409);
  expect(await read(db,job)).toEqual(posted);
  await page.reload();
  await openStudent(page);
  const newer=(await board(page)).profile;
  expect(newer).toMatchObject({revision:2,name:replacement.name});
  const document=page.getByRole('link',{name:'Download '+replacement.name});
  await checkBytes(page,await ticket(page,await document.getAttribute('href')),replacement);
  await checkBytes(page,await ticket(page,pathFor(profile.path)),first);
  await expect(submit).toHaveCount(0);
  expect((await post(page,apply(job,newer))).status()).toBe(409);
  const second=await browser.newPage();
  try{
    await signIn(second,'jobs-applicant',studentPage);
    await openStudent(second);
    await expect(second.getByRole('link',{name:'Download '+replacement.name})).toBeVisible();
    await expect(card(second,title)).toContainText('Applied');
    const oldLink=await ticket(second,pathFor(newer.path));
    await button(second,'Remove résumé').click();
    const removing=second.getByRole('dialog',{name:'Remove current résumé'});
    const removal=second.waitForResponse(r=>r.url().endsWith(endpoint) && r.request().method()==='POST');
    await button(removing,'Confirm removal').click();
    expect((await removal).status()).toBe(200);
    // Radix hides background links while the dialog is open. Confirm the
    // write on both sides before attempting to redeem an earlier ticket.
    await expect(removing).toHaveCount(0);
    await expect(second.getByRole('link',{name:'Download '+replacement.name})).toHaveCount(0);
    expect((await board(page)).profile).toEqual({id:null,revision:3,name:null,path:null});
    await denied(page,pathFor(newer.path));
    await denied(page,oldLink);
    expect(await read(db,job)).toEqual(posted);
    await checkBytes(second,await ticket(second,pathFor(profile.path)),first);
  }finally{await second.close();}
});

test('placements-handling limit file access to the current campus handler and undo it on release or withdrawal',async({page,browser,login})=>{
  const {db,job,title}=await fixture('jobs-handled',1801);
  const file=pdf('only-for-handler');
  await login('jobs-handled',studentPage);
  const doc=await save(page,file);
  const {id:key}=await mutate(page,apply(job,doc));
  const admin=await browser.newPage(),peer=await browser.newPage();
  try{
    await signIn(admin,'admin',office);
    await signIn(peer,'register-other-admin',office);
    const url=pathFor(doc.path);
    await denied(admin,url);
    await button(admin,'Applications').click();
    const row=card(admin,title);
    await expect(row).not.toContainText('jobs-handled');
    await button(row,'Take for review').click();
    const link=row.getByRole('link',{name:'Submitted résumé'});
    await expect(link).toHaveAttribute('href',url);
    await expect(row).toContainText('[Synthetic] jobs-handled');
    await admin.reload();
    await button(admin,'Applications').click();
    await expect(link).toBeVisible();
    await denied(peer,url);
    expect(JSON.stringify(await board(peer))).not.toContain(doc.path);
    const ticketUrl=await ticket(admin,url);
    await denied(peer,ticketUrl);
    await checkBytes(admin,ticketUrl,file);
    await denied(admin,ticketUrl);
    expect((await post(peer,handle(key,'release',2))).status()).toBe(403);
    const unused=await ticket(admin,url);
    await button(row,'Release review').click();
    await expect(link).toHaveCount(0);
    await denied(admin,unused);
    await denied(admin,url);
    const claim=await mutate(peer,handle(key,'claim',3));
    expect(claim).toMatchObject({revision:4,id:key});
    await checkBytes(peer,await ticket(peer,url),file);
    const pending=await ticket(peer,url);
    await page.reload();
    await openStudent(page);
    const applicant=card(page,title);
    await button(applicant,'Withdraw application').click();
    const confirm=page.getByRole('dialog',{name:'Withdraw application'});
    await button(confirm,'Cancel').click();
    expect(await read(db,job)).toMatchObject([{status:'APPLIED'}]);
    await button(applicant,'Withdraw application').click();
    await button(confirm,'Confirm withdrawal').click();
    await expect(applicant).toContainText('Withdrawn');
    await denied(peer,pending);
    await denied(peer,url);
    expect((await post(admin,handle(key,'claim',5))).status()).toBe(409);
    expect(await read(db,job)).toMatchObject([{id:key,status:'WITHDRAWN'}]);
    await checkBytes(page,await ticket(page,url),file);
    expect((await post(page,apply(job,doc))).status()).toBe(409);
  }finally{await admin.close();await peer.close();}
});

test('placements-application-denials require a current student, verified private file and explicit future deadline',async({page,login})=>{
  const {db,owner,job}=await fixture('jobs-checks',1802);
  await login('jobs-checks',studentPage);
  expect((await post(page,apply(job,{id:id(1921)}))).status()).toBe(409);
  for(const invalid of [
    {name:'blank.pdf',mimeType:'application/pdf',buffer:Buffer.alloc(0)},
    {name:'pretend.pdf',mimeType:'application/pdf',buffer:Buffer.from('Plain text')},
    {name:'resume.txt',mimeType:'text/plain',buffer:Buffer.from('Plain text')},
    {...pdf('wrong'),mimeType:'text/html'},
  ]){
    expect([400,415]).toContain((await upload(page,invalid)).status());
  }
  const user=await asUser('jobs-checks');
  const attempted={job_post_id:job,student_id:owner,status:'SELECTED',resume_url:'storage://resumes/other'};
  expect((await user.from('applications').insert(attempted)).error).toBeTruthy();
  expect(await read(db,job)).toEqual([]);
  const doc=await save(page,pdf('verified'));
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kolkata'}).format(new Date());
  const change=fields=>rows(db.from('job_posts').update(fields).eq('id',job).select('revision').single());
  for (const deadline of [null,'2000-02-12',today]){
    const {revision}=await change({deadline});
    expect((await post(page,{...apply(job,doc),version:revision})).status()).toBe(409);
  }
  expect(await read(db,job)).toEqual([]);
  const {revision}=await change({deadline:'2099-01-01'});
  expect((await post(page,apply(id(841),doc))).status()).toBe(403);
  expect((await post(page,apply(job,doc))).status()).toBe(409);
  const set=value=>rows(db.from('students').update({withdrawn_on:value}).eq('id',owner));
  await set(today);
  try{
    expect((await post(page,{...apply(job,doc),version:revision})).status()).toBe(403);
    await denied(page,pathFor(doc.path));
    expect(await read(db,job)).toEqual([]);
  }finally{await set(null);}
  expect((await post(page,{...apply(job,doc),version:revision})).status()).toBe(200);
  expect(await read(db,job)).toMatchObject([{status:'APPLIED'}]);
});

test('placements-competing-requests replay one submission, serialize claim races, deny stale actions and recheck authority',async({page,login,browser})=>{
  const {db,job}=await fixture('jobs-concurrent',1803);
  await login('jobs-concurrent',studentPage);
  const doc=await save(page,pdf('race'));
  const params={...apply(job,doc),request:randomUUID()};
  const [a,b]=await Promise.all([mutate(page,params),mutate(page,params)]);
  expect(a.id).toBeTruthy();
  expect(b).toEqual(a);
  expect((await post(page,{...params,post:id(840)})).status()).toBe(409);
  expect((await post(page,apply(job,doc))).status()).toBe(409);
  const before=await read(db,job);
  expect(before).toMatchObject([{id:a.id,status:'APPLIED'}]);
  const tabs=await Promise.all([browser.newPage(),browser.newPage()]);
  const admins=['admin','register-other-admin'];
  try{
    await Promise.all(tabs.map((p,i)=>signIn(p,admins[i],office)));
    const outcomes=await Promise.all(tabs.map(p=>post(p,handle(a.id))));
    expect(outcomes.map(r=>r.status()).sort()).toEqual([200,409]);
    const winner=outcomes.findIndex(r=>r.status()===200);
    const current=tabs[winner],alternate=tabs[1-winner];
    expect((await post(current,handle(a.id,'release',1))).status()).toBe(409);
    const link=pathFor(doc.path);
    await denied(alternate,link);
    const pending=await ticket(current,link);
    const actor=await person(admins[winner]);
    const activate=is_active=>rows(db.from('users').update({is_active}).eq('id',actor));
    await activate(false);
    try{
      // The shared inactive-account gate runs before the document handler.
      const blocked=await raw(current,pending);
      expect(blocked.status()).toBe(403);
      expect(await blocked.json()).toEqual({error:'Account unavailable'});
      expect((await post(alternate,handle(a.id,'claim',2))).status()).toBe(200);
    }finally{await activate(true);}
    await denied(current,link);
    await checkBytes(alternate,await ticket(alternate,link),pdf('race'));
    const result=await read(db,job);
    expect(result).toHaveLength(1);
    expect(result[0].resume_url).toBe(before[0].resume_url);
  }finally{await Promise.all(tabs.map(p=>p.close()));}
});

test('placements-scope-and-flags enforce disabled placement settings and exclude applications and files from unrelated roles',async({page,login,browser})=>{
  const {db,job,title,owner}=await fixture('jobs-private',1804);
  await login('jobs-private',studentPage);
  const doc=await save(page,pdf('private'));
  const accepted=await mutate(page,apply(job,doc));
  const before=await read(db,job);
  const path=pathFor(doc.path);
  for(const alias of ['student','faculty','program-head','hod','guardian','admin-au','org-admin','super-admin']){
    const client=await asUser(alias);
    expect(await rows(client.from('applications').select('id,status').eq('id',accepted.id))).toEqual([]);
    expect((await client.storage.from('resumes').download(doc.path)).error).toBeTruthy();
    expect((await client.storage.from('resumes').createSignedUrl(doc.path,60)).error).toBeTruthy();
  }
  for(const alias of ['student','org-admin','super-admin','admin-au']){
    const viewer=await browser.newPage();
    try{
      await signIn(viewer,alias);
      await denied(viewer,path);
      const response=await viewer.request.get(endpoint);
      expect([200,403]).toContain(response.status());
      const body=await response.text();
      for(const value of [doc.path,doc.name,accepted.id]) expect(body.includes(value)).toBe(false);
      if(alias==='student') expect(body.includes(owner)).toBe(false);
      expect((await post(viewer,handle(accepted.id))).status()).toBe(403);
    }finally{await viewer.close();}
  }
  const admin=await browser.newPage();
  try{
    await signIn(admin,'admin',office);
    await mutate(admin,handle(accepted.id));
    const pending=await ticket(admin,path);
    const settings=await rows(db.from('organizations').select('features').eq('id',id(1)).single());
    const toggle=features=>rows(db.from('organizations').update({features}).eq('id',id(1)));
    const confirmed=await read(db,job);
    await toggle(settings.features.filter(f=>f!=='placements'));
    try{
      await denied(page,path);
      await denied(admin,pending);
      for(const actor of [admin,page]){
        const result=await actor.request.get(endpoint);
        expect(result.status()).toBe(403);
        expect((await result.text()).includes(title)).toBe(false);
      }
      expect((await upload(page,pdf('disabled'),1)).status()).toBe(403);
      const client=await asUser('jobs-private');
      expect((await client.storage.from('resumes').download(doc.path)).error).toBeTruthy();
      expect(await rows(client.from('job_posts').select('id').eq('id',job))).toEqual([]);
      expect((await post(page,apply(job,doc))).status()).toBe(403);
      await page.reload();
      await expect(page.getByText('Placements are unavailable at this institution.')).toBeVisible();
      expect(await read(db,job)).toEqual(confirmed);
    }finally{await toggle(settings.features);}
    await checkBytes(admin,await ticket(admin,path),pdf('private'));
    expect((await read(db,job))[0].resume_url).toBe(before[0].resume_url);
  }finally{await admin.close();}
});

test('placements-company-lifecycle confirm a campus recruiter, update it and close it to new openings',async({page,login})=>{
  const db=fixtures();
  const list=()=>rows(db.from('companies').select('*').eq('institution_id',campus).eq('name','Practical Learning'));
  await login('admin',office+'/companies');
  await button(page,'Register company').click();
  const form=page.getByRole('dialog',{name:'Company details'});
  const name=form.getByLabel('Company name');
  await name.fill('Practical Learning');
  await form.getByLabel('Website').fill('not a website');
  await expect(button(form,'Save company')).toBeDisabled();
  expect(await list()).toEqual([]);
  await form.getByLabel('Website').fill('https://practice.example.invalid');
  await form.getByLabel('Description').fill('Local synthetic role partner');
  await button(form,'Save company').click();
  await expect(form).toHaveCount(0);
  await page.reload();
  const companyCard=card(page,'Practical Learning');
  await expect(companyCard).toContainText('Local synthetic role partner');
  const [row]=await list();
  expect(row).toMatchObject({revision:1,institution_id:campus,website:'https://practice.example.invalid'});
  const duplicate=await post(page,{action:'company',campus,name:' practical learning '});
  expect(duplicate.status()).toBe(409);
  await button(companyCard,'Edit company').click();
  await name.fill('Practical Learning updated');
  await button(form,'Save company').click();
  await expect(form).toHaveCount(0);
  const changed=await rows(db.from('companies').select('*').eq('id',row.id).single());
  expect(changed).toMatchObject({revision:2,name:'Practical Learning updated'});
  expect((await post(page,{action:'company',id:row.id,version:1,campus,name:'stale company'})).status()).toBe(409);
  expect((await post(page,{action:'company',id:row.id,version:2,campus:id(200),name:'move'})).status()).toBe(403);
  expect(await rows(db.from('companies').select('*').eq('id',row.id).single())).toEqual(changed);
  await button(companyCard,'Archive company').click();
  await button(page.getByRole('dialog',{name:'Archive company'}),'Confirm archive').click();
  await expect(companyCard).toContainText('Archived');
  expect((await post(page,{action:'drive',company:row.id,title:'Not available',deadline:'2099-05-03'})).status()).toBe(409);
  await button(companyCard,'Restore company').click();
  await expect(companyCard).not.toContainText('Archived');
  expect(await rows(db.from('companies').select('archived,revision').eq('id',row.id).single()))
    .toEqual({archived:false,revision:4});
});

test('placements-drive-lifecycle post across owned campuses, reject stale edits, prevent reassignment and preserve history',async({page,login,browser})=>{
  const db=fixtures(),second=id(1820);
  await rows(db.from('institutions').insert({id:second,name:'Practice annex',academic_time_zone:'Asia/Kolkata',organization_id:id(1)}));
  const employer=id(1821);
  await rows(db.from('companies').insert({id:employer,name:'Annex partner',institution_id:second}));
  await login('org-admin',adminPage);
  await button(page,'Drives').click();
  await button(page,'Register Drive').click();
  const form=page.getByRole('dialog',{name:'Drive details'});
  const select=form.getByLabel('Company recruiter');
  await expect(select.getByRole('option',{name:'Sydney training partner'})).toHaveCount(0);
  await select.selectOption(employer);
  await form.getByLabel('Job designation').fill('Annex traineeship');
  await form.getByLabel('Closing date').fill('2099-04-02');
  await button(form,'Submit Registration').click();
  await expect(form).toHaveCount(0);
  const drive=card(page,'Annex traineeship');
  await expect(drive).toContainText('Practice annex');
  const original=await rows(db.from('job_posts').select('*').eq('company_id',employer).single());
  expect(original).toMatchObject({institution_id:second,revision:1,deadline:'2099-04-02'});
  const change={action:'drive',id:original.id,version:1,company:employer,title:'Annex placement',deadline:'2099-05-03'};
  const other=await browser.newPage();
  try{
    await signIn(other,'admin',office);
    expect((await post(other,change)).status()).toBe(403);
    expect(JSON.stringify(await board(other))).not.toContain('Annex traineeship');
  }finally{await other.close();}
  expect((await post(page,{...change,company})).status()).toBe(403);
  expect((await post(page,{...change,company:id(831)})).status()).toBe(403);
  expect((await post(page,{...change,id:id(841),company:id(831)})).status()).toBe(403);
  const direct=await asUser('org-admin');
  expect((await direct.from('job_posts').update({company_id:company}).eq('id',original.id)).error).toBeTruthy();
  expect(await rows(db.from('job_posts').select('*').eq('id',original.id).single())).toEqual(original);
  await button(drive,'Edit drive').click();
  await form.getByLabel('Job designation').fill(change.title);
  await form.getByLabel('Closing date').fill(change.deadline);
  await button(form,'Save drive').click();
  await expect(form).toHaveCount(0);
  await page.reload();
  await button(page,'Drives').click();
  const updated=card(page,change.title);
  await expect(updated).toBeVisible();
  expect((await post(page,change)).status()).toBe(409);
  await button(updated,'Close drive').click();
  await button(page.getByRole('dialog',{name:'Close drive'}),'Confirm closure').click();
  await expect(updated).toContainText('Closed');
  expect(await rows(db.from('job_posts').select('closed,revision,title,deadline').eq('id',original.id).single()))
    .toEqual({closed:true,revision:3,title:change.title,deadline:change.deadline});
  await button(updated,'Reopen drive').click();
  await expect(updated).toContainText('Accepting applications');
  expect((await board(page)).drives.some(p=>p.institution_id===campus)).toBe(true);
});

test('super-admin-drive-management manage only enabled boards without a wider right to review',async({page,login})=>{
  const db=fixtures();
  await login('super-admin',superPage);
  const portal=await board(page);
  expect(portal.campuses.some(c=>c.id===id(200))).toBe(true);
  expect(portal.applications).toEqual([]);
  expect(portal.campuses.some(c=>c.id===id(300))).toBe(false);
  await button(page,'Drives').click();
  await expect(button(page,'Applications')).toHaveCount(0);
  await button(page,'Register Drive').click();
  const form=page.getByRole('dialog',{name:'Drive details'});
  await form.getByLabel('Company recruiter').selectOption(id(831));
  await form.getByLabel('Job designation').fill('Summer training');
  await form.getByLabel('Closing date').fill('2099-11-23');
  await button(form,'Submit Registration').click();
  const drive=card(page,'Summer training');
  await expect(drive).toContainText('Sydney training partner');
  await button(drive,'Close drive').click();
  await button(page.getByRole('dialog',{name:'Close drive'}),'Confirm closure').click();
  await expect(drive).toContainText('Closed');
  const recorded=await rows(db.from('job_posts').select('institution_id,company_id,closed').eq('title','Summer training').single());
  expect(recorded).toEqual({institution_id:id(200),company_id:id(831),closed:true});
});

test('placements-role-reports separate programs, assigned rosters and campuses without invented results',async({browser})=>{
  const db=fixtures();
  const reportStudent=await person('designer');
  const other=await person('neighbor');
  const primary=await person('student');
  const selected={id:id(1822),student_id:reportStudent,job_post_id:id(840),status:'SELECTED'};
  await rows(db.from('applications').insert(selected));
  for(const [alias,role,allowed,denied] of [
    ['program-head','program-head',[primary],[reportStudent,other]],
    ['hod','hod',[primary,reportStudent],[other]],
    ['faculty','faculty',[primary],[other,reportStudent]],
    ['admin','institution-admin',[primary,reportStudent,other],[]],
  ]){
    const page=await browser.newPage();
    try{
      await signIn(page,alias,'/dashboard/'+role+'/placements');
      const dataset=await board(page);
      const visible=dataset.students.map(row=>row.id);
      for(const key of allowed) expect(visible.includes(key)).toBe(true);
      for(const key of denied) expect(visible.includes(key)).toBe(false);
      expect(JSON.stringify(dataset)).not.toMatch(/min_cgpa|sgpa|LPA|recruiting@|@skillarc-fixtures|backlogs_allowed|eligible_branches|vacancies/i);
      await button(page,'Students Database').click();
      if(allowed.includes(reportStudent)){
        const studentRow=page.getByRole('row').filter({hasText:'[Synthetic] designer'});
        await expect(studentRow).toContainText('Selected');
        await expect(studentRow).toContainText('India training partner');
      }else await expect(page.getByText('[Synthetic] designer',{exact:true})).toHaveCount(0);
      if(alias!=='admin') await expect(button(page,'Applications')).toHaveCount(0);
    }finally{await page.close();}
  }
});

test("placements-file-recovery reject an oversized upload, check the exact limit, and revalidate a private link", async ({ login, page, browser }) => {
  const { db, job, owner } = await fixture("jobs-files",1805)
  await login("jobs-files",studentPage)
  await openStudent(page)
  const max = 15 * 1024 * 1024
  const format = size => {
    const buffer = Buffer.alloc(size, 32)
    buffer.write("%PDF-1.4\n")
    buffer.write("%%EOF\n", size - 6)
    return { ...pdf("boundary"), buffer }
  }
  const invalid = format(max + 1)
  const rejection = await upload(page,invalid)
  expect([400,413]).toContain(rejection.status())
  expect((await board(page)).profile).toMatchObject({ id:null,revision:0 })
  const item = format(max)
  const file = await save(page,item)
  const link = pathFor(file.path)
  const pending = await ticket(page,link)
  const token = new URL(pending).searchParams.get("ticket")
  await rows(db.from("private_file_tickets").update({expires_at:new Date(Date.now()-1000).toISOString()}).eq("id",token))
  await denied(page,pending)
  await checkBytes(page,await ticket(page,link),item)
  const legacy = pdf("previous")
  const client = await asUser("jobs-files")
  const legacyKey = "resumes/"+owner+"/previous.pdf"
  const uploaded = await client.storage.from("resumes").upload(legacyKey, legacy.buffer,{contentType:legacy.mimeType})
  expect(uploaded.error).toBeNull()
  await checkBytes(page,await ticket(page,pathFor(legacyKey)),legacy)
  const visitor = await browser.newPage()
  try {
    await signIn(visitor,"admin",office)
    await denied(visitor,pathFor(legacyKey))
  } finally { await visitor.close() }
  const direct = await client.storage.from("resumes").upload(file.path,legacy.buffer,{contentType:legacy.mimeType,upsert:true})
  expect(direct.error).toBeTruthy()
  expect((await post(page,{...apply(job,file),resume_url:legacyKey})).status()).toBe(400)
  expect(await read(db,job)).toEqual([])
  const temp = await ticket(page,link)
  const update = await upload(page,pdf("new-current"),1)
  expect(update.status()).toBe(200)
  await denied(page,temp)
  await denied(page,link)
  await page.reload()
  await openStudent(page)
  await expect(page.getByRole("link",{name:"Download new-current.pdf"})).toBeVisible()
})

test("placements-recovery handle a lost company confirmation once and recover a failed refresh from the keyboard", async ({ page, login }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login("admin", office + "/companies")
  const db = fixtures()
  const name = "Campus partner recovery"
  const stored = () => rows(db.from("companies").select("id,revision").eq("name", name).eq("institution_id", campus))
  const add = button(page, "Register company")
  await add.press("Enter")
  const dialog = page.getByRole("dialog", { name: "Company details" })
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(add).toBeFocused()
  await add.press("Space")
  const field = dialog.getByLabel("Company name")
  await field.fill(name)
  let sent = false
  await page.route("**" + endpoint, async route => {
    const result = await route.fetch()
    sent = result.ok()
    await route.abort("failed")
  }, { times: 1 })
  const save = button(dialog, "Save company")
  await save.press("Enter")
  await expect(dialog.getByRole("alert")).toContainText("Could not confirm")
  expect(sent).toBe(true)
  await expect(field).toHaveValue(name)
  const original = await stored()
  expect(original).toMatchObject([{revision:1}])
  await save.press("Enter")
  await expect(dialog).toHaveCount(0)
  await expect(card(page, name)).toBeVisible()
  expect(await stored()).toEqual(original)
  await page.route("**" + endpoint, route => route.abort(), {times:1})
  await button(page, "Refresh placements").click()
  await expect(page.getByRole("alert").filter({hasText:"Could not load placements"})).toBeVisible()
  await button(page,"Refresh placements").press("Enter")
  await expect(card(page,name)).toBeVisible()
  await page.getByLabel("Search companies").fill("absent company")
  await expect(page.getByText("No matching companies.")).toBeVisible()
  await page.getByLabel("Search companies").fill("")
  await expect(card(page,name)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  expect(await stored()).toEqual(original)
})

test("placements-dated-membership require a current enrolment when an explicit history exists",async({page,login,browser})=>{
  const { db,owner,job }=await fixture("jobs-dated",1806)
  await login("jobs-dated", studentPage)
  const officer=await browser.newPage()
  const former=await browser.newPage()
  try {
    await signIn(officer,"admin",office)
    await signIn(former,"withdrawn",studentPage)
    const record = {
      id:id(1823),institution_id:campus,student_id:owner,program_id:id(1815),section_id:id(1816),
      status:"ENROLLED",started_at:"2020-01-01",ended_at:"2098-12-12",
    }
    await rows(db.from("enrolments").insert(record))
    const file=await save(page,pdf("dated"))
    const result=await mutate(page,apply(job,file))
    await mutate(officer,handle(result.id))
    const stored=await read(db,job)
    const path=pathFor(file.path)
    const open=await ticket(officer,path)
    const member=status=>rows(db.from("enrolments").update(status).eq("id",record.id))
    const alias=await person("withdrawn")
    expect.soft((await former.request.get(endpoint)).status()).toBe(403)
    expect.soft((await board(officer)).students.some(s=>s.id===alias)).toBe(false)
    for (const values of [
      {status:"WITHDRAWN"}, {status:"COMPLETED"}, { status:"ON_LEAVE" },
      {status:"ACTIVE",started_at:"2097-09-01"}, {status:"ENROLLED",started_at:"2020-01-01",ended_at:"2020-11-21"},
    ]) {
      await member(values)
      expect((await page.request.get(endpoint)).status()).toBe(403)
      expect((await upload(page,pdf("inactive"),1)).status()).toBe(403)
      await denied(officer,path)
      await denied(page,path)
      const overview=await board(officer)
      expect(overview.students.some(s=>s.id===owner)).toBe(false)
      expect(JSON.stringify(overview)).not.toContain("jobs-dated")
      expect(await read(db,job)).toEqual(stored)
    }
    await denied(officer,open)
    await member({ status:"ACTIVE",ended_at:null })
    await checkBytes(page,await ticket(page,path),pdf("dated"))
    await checkBytes(officer,await ticket(officer,path),pdf("dated"))
    expect((await board(officer)).students.some(s=>s.id===owner)).toBe(true)
    expect(await read(db,job)).toEqual(stored)
  } finally { await officer.close();await former.close() }
})
