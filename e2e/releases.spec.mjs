import { test, expect, signIn } from './roles.mjs';
import { asUser, rows } from './local.mjs';
import { fixtureId as id } from '../scripts/fixtures/academic.mjs';
import { subject, task, course, facultyPage, studentPage, assignmentPage } from './course.mjs';

const button=(page,name)=>page.getByRole('button',{name,exact:true});
const list=(client,key)=>rows(client.from('submissions').select('id,status,grade,feedback')
  .eq('id',key));
const history=client=>rows(client.rpc('academic_result_history',{p_subject:subject}));
const change=(client,...entries)=>client.rpc('change_academic_results',{p_changes:entries});
const entry=(row,expected,action,more={})=>({
  kind:'submission',target_id:row.id,student_id:row.student_id,work_revision:1,expected,action,...more,
});
async function exercise(number,title,two=false) {
  const key=await task(number,title);
  const {db,teacher,reader,partner}=await course();
  const items=(two?[reader,partner]:[reader]).map((student_id,index)=>({
    id:id(number+1+index),student_id,assignment_id:key,code_content:'Lesson '+number+' version '+index,status:'pending',
  }));
  await rows(db.from('submissions').insert(items));
  return {db,teacher,reader,partner,key,row:items[0],other:items[1]};
}
const selectTask=async(page,title)=>{
  await button(page,'Evaluation').click();
  await page.getByRole('heading',{name:title,exact:true}).click();
};
const grade=async(page,score,feedback)=>{
  await page.getByPlaceholder('Score',{exact:true}).fill(String(score));
  await page.getByPlaceholder(/evaluation remarks/).fill(feedback);
  await page.getByRole('button',{name:/Save (Grade|draft)/i}).click();
};

test('faculty-grade-and-release retain an earlier publication while revising it, then explicitly withdraw',async ({
  page,login,browser,
})=>{
  const title='Chart symbols';
  const {row,key,teacher,reader,db}=await exercise(1560,title);
  const actor=await asUser('lab-tutor');
  const student=await asUser('lab-reader');
  const peer=await asUser('lab-second');
  const family=await asUser('lab-family');
  const child=await browser.newPage();
  const message='Check the north arrow.';
  const next='Explain the map scale.';
  const alerts=()=>rows(db.from('notifications').select('id,message').eq('user_id',reader).ilike('message','%'+title+'%'));
  const notices=()=>rows(db.from('notifications').select('title,message').eq('user_id',reader).eq('title','Result published'));
  const before=await alerts();
  const start=(await notices()).length;
  try {
    await page.clock.install();
    await login('lab-tutor',facultyPage);
    await selectTask(page,title);
    await grade(page,81,message);
    await expect(button(page,'Graded (1)').or(page.getByText(/Draft saved/i).first()).first()).toBeVisible();
    for(const session of [student,family]){
      expect.soft(await list(session,row.id)).toEqual([{id:row.id,grade:null,status:'pending',feedback:null}]);
    }
    expect.soft(await alerts()).toEqual(before);
    expect(await notices()).toHaveLength(start);
    await signIn(child,'lab-reader',assignmentPage(key));
    await expect.soft(child.getByText(new RegExp(message))).toHaveCount(0,{timeout:1500});
    await page.reload();
    await selectTask(page,title);
    await button(page,'Graded (1)').click();
    await expect(page.getByPlaceholder('Score',{exact:true})).toHaveValue('81');
    await expect(button(page,'Publish result')).toBeVisible({timeout:3000});
    await button(page,'Publish result').click();
    await expect(button(page,'Unpublish result')).toBeVisible();
    expect(await notices()).toHaveLength(start+1);
    expect((await notices()).every(item=>item.message==='A course result is now available. Sign in to review it.')).toBe(true);
    const published=[{id:row.id,status:'graded',grade:81,feedback:message}];
    for(const session of [student,family])expect(await list(session,row.id)).toEqual(published);
    await child.reload();
    await expect(child.getByText(/Check the north arrow/).first()).toBeVisible();
    await grade(page,93,next);
    await expect(page.getByText(/Draft saved/i).first()).toBeVisible();
    await child.reload();
    await expect(child.getByText(/Check the north arrow/).first()).toBeVisible();
    await expect(child.getByText(/Explain the map scale/)).toHaveCount(0);
    expect(await notices()).toHaveLength(start+1);
    const latest=entry(row,3,'publish');
    for(const name of ['lab-second','lab-reader','lab-family','unassigned','admin','faculty-au']){
      const client=await asUser(name);
      expect((await change(client,latest)).error).toBeTruthy();
    }
    expect((await change(actor,entry(row,1,'publish'))).error).toBeTruthy();
    expect(await list(student,row.id)).toEqual(published);
    expect(await history(peer)).toEqual([]);
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 5000));
    await button(page,'Publish result').click();
    await expect(page.getByText('Results published.',{exact:true})).toBeVisible();
    await expect(page.getByText('Published · 93/100',{exact:true}).filter({visible:true})).toBeVisible();
    await expect.poll(()=>list(family,row.id)).toEqual([{...published[0],grade:93,feedback:next}]);
    await child.reload();
    await expect(child.getByText(/Explain the map scale/).first()).toBeVisible();
    await page.clock.fastForward(2000);
    await button(page,'Unpublish result').click();
    await expect(page.getByText('Result unpublished.',{exact:true})).toBeVisible();
    await page.clock.fastForward(1500);
    await expect(page.getByText('Result unpublished.',{exact:true})).toBeVisible();
    await page.clock.fastForward(1500);
    await expect(page.getByText('Result unpublished.',{exact:true})).toHaveCount(0);
    await page.clock.resume();
    await expect.poll(()=>list(student,row.id)).toEqual([{id:row.id,grade:null,status:'pending',feedback:null}]);
    await child.reload();
    await expect(child.getByText(/Explain the map scale|Check the north arrow|Graded \(/)).toHaveCount(0);
    expect(await notices()).toHaveLength(start+2);
    const events=(await history(actor)).filter(v=>v.target_id===row.id);
    expect(events.map(v=>[v.action,v.sequence,v.score])).toEqual([
      ['draft',1,81],['publish',2,81],['draft',3,93],['publish',4,93],['unpublish',5,93],
    ]);
    expect(events.every(v=>v.actor_id===teacher && Date.parse(v.recorded_at)>0 && v.work_revision===1)).toBe(true);
    await page.reload();
    await selectTask(page,title);
    await button(page,'Graded (1)').click();
    await page.getByText('Publication history',{exact:true}).click();
    await expect(page.getByText(/Unpublished · 93/)).toBeVisible();
  } finally {await child.close();}
});

test('student-published-results direct detail, report card, grade alias, family and revocation agree',async ({
  page,login,browser,
})=>{
  const title='Coastal habitat survey';
  const {row,db,reader}=await exercise(1564,title);
  const teacher=await asUser('lab-tutor');
  const family=await browser.newPage();
  const message='A detailed coast survey';
  const draft='Draft change reserved for review';
  const read=async (p,path,expected)=>{
    let response=await p.goto(path);
    if (path==='/dashboard/student/grades') {
      // The streaming redirect document itself is not a report card.
      await expect(p).toHaveURL(/\/student\/report-card$/);
      await expect(p.getByText(new RegExp(message)).first()).toBeVisible();
      response=await p.reload();
    }
    const html=await response.text();
    expect(html.includes(message)).toBe(expected);
    expect(html.includes(draft)).toBe(false);
    if (expected && path.includes('/assignments')) {
      await p.getByRole('button',{name:new RegExp(title)}).click();
    } else if (expected && path.includes('/parent')) {
      const toggle=p.getByRole('button',{name:/LAB1501/});
      if(!await p.getByText('Feedback: '+message,{exact:true}).isVisible())await toggle.click();
    }
    if(expected) await expect(p.getByText(new RegExp(message)).first()).toBeVisible();
    else await expect(p.getByText(new RegExp(message))).toHaveCount(0);
  };
  try {
    await login('lab-reader');
    await signIn(family,'lab-family');
    await rows(change(teacher,entry(row,0,'draft',{score:76,feedback:message})));
    await read(page,'/dashboard/student/report-card',false);
    await read(family,'/dashboard/parent/grades',false);
    await read(family,'/dashboard/parent/assignments',false);
    await rows(change(teacher,entry(row,1,'publish')));
    await read(page,'/dashboard/student/grades',true);
    await expect(page).toHaveURL(/\/student\/report-card$/);
    await expect(page.getByText('76/100',{exact:true}).first()).toBeVisible();
    await read(family,'/dashboard/parent/grades',true);
    await read(family,'/dashboard/parent/assignments',true);
    await rows(change(teacher,entry(row,2,'draft',{score:61,feedback:draft})));
    await read(page,'/dashboard/student/report-card',true);
    await read(family,'/dashboard/parent/grades',true);
    await read(family,'/dashboard/parent/assignments',true);
    await rows(db.from('parent_student_relations').delete().eq('student_id',reader).eq('id',id(1513)));
    await read(family,'/dashboard/parent/grades',false);
    await read(family,'/dashboard/parent/assignments',false);
    expect(await list(await asUser('lab-family'),row.id)).toEqual([]);
    await rows(change(teacher,entry(row,3,'unpublish')));
    await read(page,'/dashboard/student/report-card',false);
    expect(await list(await asUser('lab-reader'),row.id)).toMatchObject([{grade:null,feedback:null}]);
  } finally {
    await family.close();
    await course();
  }
});

test('grade-bulk-publication releasing a set is atomic and concurrent releases apply once',async ({page,login})=>{
  const name='Two field teams';
  const {row,other,db}=await exercise(1567,name,true);
  const teacher=await asUser('lab-tutor');
  const peer=await asUser('lab-tutor');
  const first=entry(row,0,'draft',{score:0,feedback:'Count zero'});
  const second=entry(other,0,'draft',{score:100,feedback:'Count all'});
  for (const bad of [-1,101,null,'',false]) expect((await change(teacher,{...first,score:bad})).error).toBeTruthy();
  await rows(change(teacher,first,second));
  const a=entry(row,1,'publish'), b=entry(other,1,'publish');
  expect((await change(teacher,a,{...b,expected:0})).error).toBeTruthy();
  expect((await change(teacher,a,a)).error).toBeTruthy();
  for(const target of [row,other]) expect(await list(db,target.id)).toMatchObject([{grade:null,feedback:null}]);
  await login('lab-tutor',facultyPage);
  await selectTask(page,name);
  await button(page,'Publish 2 drafts').click();
  await expect.poll(()=>list(db,row.id)).toMatchObject([{grade:0,feedback:'Count zero'}]);
  expect(await list(db,other.id)).toMatchObject([{grade:100,feedback:'Count all'}]);
  const left=entry(row,2,'unpublish'),right=entry(other,2,'unpublish');
  const race=await Promise.all([change(teacher,left,right),change(peer,right,left)]);
  expect(race.filter(r=>!r.error)).toHaveLength(1);
  for(const target of [row,other]) expect(await list(db,target.id)).toMatchObject([{grade:null,feedback:null}]);
});

test('gradebook-revision draft and publish a custom column without changing the previous visible score',async ({
  page,login,browser,
})=>{
  const {reader,db,teacher}=await course();
  const instructor=await asUser('lab-tutor');
  const learner=await asUser('lab-reader');
  const family=await asUser('lab-family');
  const second=await asUser('lab-second');
  const title='Report quality';
  const column=id(1570);
  await rows(db.from('grade_columns').insert({id:column,subject_id:subject,title,created_by:teacher,
    type:'custom',weight:0,max_score:100,is_active:true}));
  const readMarks=client=>rows(client.from('grade_entries').select('score,feedback')
    .eq('column_id',column).eq('student_id',reader));
  // Clients using the earlier authorized entry path still save private drafts.
  await rows(instructor.from('grade_entries').insert({column_id:column,student_id:reader,graded_by:teacher,score:77}));
  for(const c of [learner,family,second])expect.soft(await readMarks(c)).toEqual([]);
  await login('lab-tutor',facultyPage);
  await button(page,'Grades').click();
  const row=page.getByRole('row').filter({hasText:'[Synthetic] lab-reader'});
  const score=row.getByRole('spinbutton',{name:'Report quality score'});
  await expect(score).toHaveValue('77',{timeout:3000});
  await score.fill('101');
  await button(row,'Save Report quality draft').click();
  await expect(page.getByText(/score between 0 and 100/i)).toBeVisible();
  expect(await readMarks(learner)).toEqual([]);
  await score.fill('86');
  await button(row,'Save Report quality draft').click();
  await expect.poll(async()=>(await history(instructor)).filter(r=>r.target_id===column).length).toBe(2);
  await button(row,'Publish Report quality').click();
  await expect.poll(()=>readMarks(learner)).toEqual([{score:86,feedback:null}]);
  expect(await readMarks(family)).toEqual([{score:86,feedback:null}]);
  const child=await browser.newPage();
  const guardian=await browser.newPage();
  const check=async(tab,shouldShow)=>{
    await tab.reload();
    const item=tab.getByText('86/100',{exact:true});
    if (shouldShow) await expect(item.first()).toBeVisible();
    else await expect(item).toHaveCount(0);
  };
  try {
    await signIn(child,'lab-reader','/dashboard/student/report-card');
    await check(child,true);
    await signIn(guardian,'lab-family','/dashboard/parent/grades');
    const toggle=guardian.getByRole('button',{name:/LAB1501/});
    if(!await guardian.getByText('86/100',{exact:true}).isVisible()) await toggle.click();
    await expect(guardian.getByText('86/100',{exact:true})).toBeVisible();
    await score.fill('72');
    await button(row,'Save Report quality draft').click();
    await expect.poll(async()=>(await history(instructor)).filter(r=>r.target_id===column).length).toBe(4);
    expect(await readMarks(learner)).toEqual([{score:86,feedback:null}]);
    await check(child,true);
    await expect(button(page,'Remove Report quality column')).toBeDisabled();
    const result=await instructor.from('grade_columns').update({max_score:200}).eq('id',column).select('id');
    expect(result.error || result.data.length===0).toBeTruthy();
    await button(row,'Unpublish Report quality').click();
    await expect.poll(()=>readMarks(learner)).toEqual([]);
    const withdrawn=(await history(instructor)).filter(r=>r.target_id===column);
    expect(withdrawn.map(r=>[r.action,r.score])).toEqual([
      ['draft',77],['draft',86],['publish',86],['draft',72],['unpublish',86],
    ]);
    expect(await readMarks(family)).toEqual([]);
    await check(child,false);
    await child.goto(studentPage);
    await button(child,'Grades').click();
    await expect(child.getByText(/72\/100|86\/100/)).toHaveCount(0);
    await page.reload();
    await button(page,'Grades').click();
    await expect(score).toHaveValue('72');
    await button(row,'Publish Report quality').click();
    await expect.poll(()=>readMarks(learner)).toEqual([{score:72,feedback:null}]);
  } finally {await Promise.all([child.close(),guardian.close()]);}
});

test('quiz-private-release a calculated quiz mark stays with the instructor until explicitly released',async ({
  page,login,browser,
})=>{
  const title='Observation quiz';
  const questions=[
    {q:'Which direction is opposite north?',options:['South','West'],answer:0},
    {q:'Which way is the sunrise?',options:['West','East'],answer:1},
  ];
  const key=await task(1571,title,{type:'Quiz',questions});
  const {db,reader}=await course();
  await login('lab-reader',assignmentPage(key));
  await page.getByRole('button',{name:/Start Quiz/}).click();
  await page.getByRole('button',{name:/South/}).click();
  await page.getByRole('button',{name:/East/}).click();
  await button(page,'Submit Exam Answers').click();
  await button(page,'Submit Quiz').click();
  await expect(page.getByText('2 questions submitted')).toBeVisible();
  const saved=await rows(db.from('submissions').select('id,grade,feedback,status,quiz_answers')
    .eq('student_id',reader).eq('assignment_id',key).single());
  expect.soft(saved).toMatchObject({grade:null,feedback:null,status:'pending',quiz_answers:[0,1]});
  await page.reload();
  await expect(page.getByText(/awaiting publication/i).first()).toBeVisible({timeout:3000});
  const staff=await browser.newPage();
  try {
    await signIn(staff,'lab-tutor',facultyPage);
    await selectTask(staff,title);
    await button(staff,'Graded (1)').click();
    await expect(staff.getByPlaceholder('Score',{exact:true})).toHaveValue('100');
    await button(staff,'Publish result').click();
    await expect(button(staff,'Unpublish result')).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Graded \(100\/100\)/).first()).toBeVisible();
    const actor=await asUser('lab-tutor');
    const updated=await actor.from('assignments').update({max_score:50}).eq('id',key).select('id');
    expect(updated.error || updated.data.length===0).toBeTruthy();
    expect((await list(await asUser('lab-reader'),saved.id))[0].grade).toBe(100);
    const redo=await (await asUser('lab-reader')).from('submissions').update({quiz_answers:[1,0]}).eq('id',saved.id);
    expect(redo.error).toBeTruthy();
    expect((await rows(db.from('submissions').select('quiz_answers').eq('id',saved.id).single())).quiz_answers).toEqual([0,1]);
  } finally {await staff.close();}
});

test('grade-statement-boundaries printed statements and CSV disclose only published marks without certification',async ({
  page,login,browser,
})=>{
  const title='River notebook';
  const {row,other}=await exercise(1573,title,true);
  const teacher=await asUser('lab-tutor');
  const student=await browser.newPage();
  const draft='Private river comment';
  const visible='Check the river bank';
  await rows(change(teacher,entry(row,0,'draft',{score:39,feedback:visible}),
    entry(other,0,'draft',{score:89,feedback:draft})));
  await rows(change(teacher,entry(row,1,'publish')));
  await rows(change(teacher,entry(row,2,'draft',{score:97,feedback:draft})));
  try {
    await signIn(student,'lab-reader',studentPage);
    await button(student,'Grades').click();
    const result=student.getByRole('row').filter({hasText:title});
    await expect(result).toContainText('39/100');
    await expect(result).toContainText(visible);
    await button(student,'Print Statement of Marks').click();
    const area=student.locator('#printable-student-grade-area');
    await expect(area.getByRole('row').filter({hasText:title})).toContainText(visible);
    await expect.soft(area).not.toContainText(/NEEDS RETAKE|PASSED|CERTIFIED|OFFICIAL|Academic Seal|Private river comment/i,{timeout:1500});
    await login('lab-tutor',facultyPage);
    await selectTask(page,title);
    const promise=page.waitForEvent('download');
    await button(page,'Export CSV').click();
    const file=await promise;
    const csv=(await (await import('node:fs/promises')).readFile(await file.path(),'utf8'));
    expect(csv).toContain(visible);
    expect(csv).toContain('"39"');
    expect(csv).not.toMatch(/Private river comment|"89"|"97"/);
    await button(page,'Grades').click();
    await button(page,'Print Marksheet').click();
    const roster=page.locator('#printable-gradebook-area');
    const learner=roster.getByRole('row').filter({hasText:'[Synthetic] lab-reader'});
    const second=roster.getByRole('row').filter({hasText:'[Synthetic] lab-partner'});
    await expect(learner.getByRole('cell',{name:'39',exact:true}).first()).toBeVisible();
    await expect(learner.getByRole('cell',{name:'97',exact:true})).toHaveCount(0);
    await expect(second.getByRole('cell',{name:'89',exact:true})).toHaveCount(0);
    await expect.soft(roster).not.toContainText(/CERTIFIED|FINALIZED|OFFICIAL|Passing Rate|verified for compliance/i,{timeout:1500});
    await button(page,'Blank Grading Form').click();
    await expect(learner.getByRole('cell',{name:'39',exact:true})).toHaveCount(0);
    await expect(roster.getByText('Class Average')).toHaveCount(0);
  }finally{await student.close();}
});
