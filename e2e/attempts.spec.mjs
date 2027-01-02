import {test,expect,signIn} from './roles.mjs';
import {fixtures,asUser,rows} from './local.mjs';
import {fixtureId as id} from '../scripts/fixtures/academic.mjs';
import {task,course,subject,facultyPage,assignmentPage,person} from './course.mjs';

const questions=[
  {q:'Where is the ridge?',options:['North','South'],answer:0},
  {q:'Where is the stream?',options:['West','East'],answer:1},
];
const quiz=(n)=>task(n,'Navigation '+n,{type:'Quiz',questions});
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const attempt=(client,key,action='read',changes={})=>client.rpc('course_attempt',{
  p_assignment:key,p_subject:subject,p_action:action,...changes,
});
const response=(key,learner)=>rows(fixtures().from('submissions').select('*')
  .eq('assignment_id',key).eq('student_id',learner));
const direct=(key,client,answers)=>client.rpc('submit_coursework',{
  p_assignment:key,p_subject:subject,p_revision:0,p_answers:answers,
});
const expectNoKeys=obj=>{
  expect(JSON.stringify(obj)).not.toMatch(/"answer":|"test_cases":|"correct":/);
};

test('quiz-recovery reload and alternate links preserve answers and the original closing time',async ({page,login})=>{
  const key=await quiz(1580);
  const learner=await asUser('lab-reader');
  const student=await person('lab-reader');
  await login('lab-reader','/dashboard/student/quiz/'+key);
  const fresh=await page.reload();
  expect.soft(await fresh.text()).not.toContain(questions[0].q);
  await page.getByRole('button',{name:/Start Quiz/}).click();
  await button(page,'North').click();
  await expect(page.getByText('Answers saved',{exact:true})).toBeVisible({timeout:4000});
  const original=await rows(attempt(learner,key));
  expect(original.answers).toEqual([0,-1]);
  expect(original.seconds_left).toBeGreaterThan(530);
  expect(original.seconds_left).toBeLessThanOrEqual(600);
  expectNoKeys(original);
  expect(await response(key,student)).toEqual([]);
  await page.reload();
  await expect(button(page,'North')).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('button',{name:/Start Quiz/})).toHaveCount(0);
  for (const link of [assignmentPage(key), '/dashboard/student/assignments/'+key,
    '/dashboard/student/quizzes/'+key, '/dashboard/student/subjects/'+subject+'/quizzes/'+key]) {
    await page.goto(link);
    await expect(button(page,'North')).toHaveAttribute('aria-pressed','true');
  }
  const restored=await rows(attempt(learner,key));
  expect(restored.expires_at).toBe(original.expires_at);
  expect(restored.seconds_left).toBeLessThanOrEqual(original.seconds_left);
  await button(page,'East').click();
  await expect.poll(async()=>(await rows(attempt(learner,key))).answers).toEqual([0,1]);
  await button(page,'Submit Exam Answers').click();
  await button(page,'Submit Quiz').click();
  await expect(page.getByText('2 questions submitted')).toBeVisible();
  const complete=await response(key,student);
  expect(complete).toMatchObject([{grade:null,status:'pending',quiz_answers:[0,1]}]);
  for(const link of ['/dashboard/student/quiz/','/dashboard/student/quizzes/','/dashboard/student/assignments/']) {
    await page.goto(link+key);
    await expect(page.getByText('Awaiting publication',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:/Start Quiz/})).toHaveCount(0);
  }
  expect((await attempt(learner,key,'start')).error).toBeTruthy();
  expect((await direct(key,learner,[1,1])).error).toBeTruthy();
  expect(await response(key,student)).toEqual(complete);
});

test('quiz-attempt-isolation only the learner can save an active attempt, stale and foreign writes fail',async ({page,login,browser})=>{
  const key=await quiz(1581);
  const a=await asUser('lab-reader'), b=await asUser('lab-reader');
  const {db,reader}=await course();
  const initial=await rows(attempt(a,key));
  expect(initial.count).toBe(2);
  expect(initial.questions).toBeNull();
  expect(initial.revision).toBe(0);
  const [first,second]=await Promise.all([rows(attempt(a,key,'start')),rows(attempt(b,key,'start'))]);
  expect(first.expires_at).toBe(second.expires_at);
  expect(first.questions).toHaveLength(2);
  expectNoKeys(first);
  const choose=(c,answers,version=first.revision)=>attempt(c,key,'answers',{p_expected:version,p_answers:answers});
  for(const answers of [[],[0],[0,1,0],['1',0],[1,2],[1,-2],[1,true],[0,0.5],null]){
    expect((await choose(a,answers)).error).toBeTruthy();
  }
  const race=await Promise.all([choose(a,[0,-1]),choose(b,[1,0])]);
  expect(race.filter(result=>!result.error)).toHaveLength(1);
  const saved=await rows(attempt(a,key));
  expect(saved.revision).toBe(first.revision+1);
  expect(saved.answers).toEqual(race.find(row=>!row.error).data.answers);
  expect((await choose(b,[1,1])).error).toBeTruthy();
  expect((await direct(key,b,[1,1])).error).toBeTruthy();
  expect((await a.from('course_drafts').select('*')).error).toBeTruthy();
  const sibling=await asUser('lab-partner');
  expect((await rows(attempt(sibling,key))).answers).toBeNull();
  expect((await choose(sibling,[1,1],saved.revision)).error).toBeTruthy();
  for(const name of ['lab-visitor','lab-tutor','lab-family','admin','student-au']){
    const client=await asUser(name);
    expect((await attempt(client,key)).error).toBeTruthy();
    expect((await choose(client,[1,0],saved.revision)).error).toBeTruthy();
  }
  const staff=await asUser('lab-tutor');
  for(const change of [{questions:questions.slice(0,1)},{max_score:10}]){
    const edit=await staff.from('assignments').update(change).eq('id',key).select('id');
    expect(edit.error || !edit.data.length).toBeTruthy();
  }
  const links = ['/dashboard/student/quiz/'+key, '/dashboard/student/quizzes/'+key,
    '/dashboard/student/assignments/'+key, assignmentPage(key),
    '/dashboard/student/subjects/'+subject+'/quizzes/'+key];
  const visitor=await browser.newPage();
  try {
    await signIn(visitor,'lab-visitor');
    for (const link of links) {
      await visitor.goto(link);
      await expect(visitor).not.toHaveURL(new RegExp(key+'$'));
      await expect(button(visitor,'North')).toHaveCount(0);
    }
  } finally {await visitor.close();}
  await login('lab-reader');
  await rows(db.from('enrolment_units').update({status:'WITHDRAWN'}).eq('id',id(1510)));
  try {
    for (const link of links) {
      await page.goto(link);
      await expect(page).not.toHaveURL(new RegExp(key+'$'));
      await expect(button(page,'North')).toHaveCount(0);
    }
    expect((await attempt(a,key)).error).toBeTruthy();
    expect((await choose(a,[1,1],saved.revision)).error).toBeTruthy();
    expect((await direct(key,a,saved.answers)).error).toBeTruthy();
    expect(await response(key,reader)).toEqual([]);
  } finally {await course();}
  expect((await rows(attempt(a,key))).answers).toEqual(saved.answers);
});

test('quiz-unanswered-confirmation cancel, recover from a failed save, explicitly submit an incomplete quiz',async ({page,login})=>{
  const key=await quiz(1582);
  const student=await person('lab-reader');
  await login('lab-reader','/dashboard/student/quizzes/'+key);
  await page.getByRole('button',{name:/Start Quiz/}).click();
  const endpoint='**/rest/v1/rpc/course_attempt';
  await page.route(endpoint,route=>route.fulfill({status:503,json:{message:'Synthetic interruption'}}));
  await button(page,'South').click();
  await expect(button(page,'Retry saving answers')).toBeVisible({timeout:4000});
  expect(await response(key,student)).toEqual([]);
  await page.unroute(endpoint);
  await button(page,'Retry saving answers').click();
  await expect(page.getByText('Answers saved',{exact:true})).toBeVisible();
  await button(page,'Submit Exam Answers').click();
  await expect(page.getByText('Unanswered Questions',{exact:true})).toBeVisible();
  await button(page,'Cancel').click();
  expect(await response(key,student)).toEqual([]);
  await button(page,'Submit Exam Answers').click();
  await button(page,'Submit Anyway').click();
  await expect(page.getByText('2 questions submitted')).toBeVisible();
  expect(await response(key,student)).toMatchObject([{quiz_answers:[1,-1],grade:null}]);
  const actor=await asUser('lab-tutor');
  const history=await rows(actor.rpc('academic_result_history',{p_subject:subject}));
  const [work]=await response(key,student);
  expect(history.filter(item=>item.target_id===work.id)).toMatchObject([{score:0,action:'draft'}]);
});

test('student-coding-submission private draft, simulated runner interruption, retry and manual review',async ({
  page,login,browser,request,
})=>{
  const title='Loop and count';
  const key=await task(1583,title,{type:'Coding Assignment',language:'python',
    test_cases:[{input:'PRIVATE-INPUT',output:'RESTRICTED-EXPECTED'}]});
  const learner=await asUser('lab-reader');
  const student=await person('lab-reader');
  const draft='def count(values):\n    return len(values)\n';
  const corrected='def count(values):\n    return sum(1 for _ in values)\n';
  const editor=page.getByPlaceholder('Write your code solution here...');
  const teacher=await browser.newPage();
  const alias='/dashboard/student/assignments/'+key;
  try {
    await login('lab-reader',alias);
    const html=await (await page.reload()).text();
    expect(html).not.toMatch(/PRIVATE-INPUT|RESTRICTED-EXPECTED/);
    await editor.fill('');
    await button(page,'Submit Code').click();
    await expect(page.getByText(/Cannot submit empty code/)).toBeVisible();
    await editor.fill(draft);
    await expect(button(page,'Save code draft')).toBeVisible({timeout:3000});
    await button(page,'Save code draft').click();
    await expect(page.getByText('Code draft saved',{exact:true})).toBeVisible();
    await page.goto(assignmentPage(key));
    await expect(editor).toHaveValue(draft);
    const saved=await rows(attempt(learner,key));
    expect(saved).toMatchObject({source:draft,language:'python',revision:1});
    expectNoKeys(saved);
    expect(await response(key,student)).toEqual([]);
    expect((await attempt(await asUser('lab-partner'),key)).data.source).toBeNull();
    for (const name of ['lab-tutor','lab-second','lab-visitor','student-au']) {
      expect((await attempt(await asUser(name),key)).error).toBeTruthy();
    }
    const stale=await attempt(learner,key,'code',{p_source:'old',p_language:'python',p_expected:0});
    expect(stale.error).toBeTruthy();
    expect((await rows(attempt(learner,key))).source).toBe(draft);
    const simulated=button(page,'Simulate code check');
    const fail=await request.post('http://127.0.0.1:38524/simulation/fail-next',{
      headers:{authorization:'Bearer '+process.env.SKILLARC_SIMULATION_KEY},data:{kind:'code'},
    });
    expect(fail.ok()).toBe(true);
    await simulated.click();
    await expect(page.getByText(/Simulated check failed/)).toBeVisible();
    await expect(editor).toHaveValue(draft);
    await simulated.click();
    await expect(page.getByText(/Simulation complete.*No code was executed/)).toBeVisible();
    expect(await response(key,student)).toEqual([]);
    await button(page,'Submit Code').click();
    await button(page,'Cancel').click();
    await expect(editor).toHaveValue(draft);
    await button(page,'Submit Code').click();
    await button(page,'Submit for Review').click();
    await expect(page.getByText('Submitted Code',{exact:true})).toBeVisible();
    await page.reload();
    await expect(page.getByText(/return len\(values\)/).first()).toBeVisible();
    expect(await response(key,student)).toMatchObject([{revision:1,language:'python',code_content:draft,grade:null}]);
    expect((await rows(attempt(learner,key))).source).toBeNull();
    await page.getByRole('button',{name:/Edit & Resubmit Solution/}).click();
    await expect(editor).toHaveValue(draft);
    await editor.fill(corrected);
    await button(page,'Resubmit Solution').click();
    await button(page,'Submit for Review').click();
    await expect.poll(()=>response(key,student)).toMatchObject([{revision:2,code_content:corrected,grade:null}]);
    await signIn(teacher,'lab-tutor',facultyPage);
    await button(teacher,'Evaluation').click();
    await teacher.getByRole('heading',{name:title,exact:true}).click();
    await expect(teacher.getByText(/return sum/).first()).toBeVisible();
    await teacher.getByText('Submission history',{exact:true}).click();
    await expect(teacher.getByText(/return len\(values\)/).first()).toBeVisible();
    await page.goto('/dashboard/student/quiz/'+key);
    await expect(page).toHaveURL(/\/dashboard\/student\/todo/);
  } finally {await teacher.close();}
});

test('quiz-clock-closure a stale tab cannot replace another answer and the clock submits the saved version once',async ({page,login})=>{
  const key=await quiz(1584);
  const other=await asUser('lab-reader');
  const student=await person('lab-reader');
  await login('lab-reader');
  await page.clock.install();
  await page.goto(assignmentPage(key));
  await page.getByRole('button',{name:/Start Quiz/}).click();
  await button(page,'North').click();
  await expect(page.getByText('Answers saved',{exact:true})).toBeVisible();
  const saved=await rows(attempt(other,key));
  await rows(attempt(other,key,'answers',{p_expected:saved.revision,p_answers:[1,1]}));
  await button(page,'West').click();
  await expect(page.getByText(/Another session changed this quiz/)).toBeVisible();
  await expect(button(page,'Submit Exam Answers')).toBeDisabled();
  expect((await rows(attempt(other,key))).answers).toEqual([1,1]);
  await page.reload();
  await expect(button(page,'South')).toHaveAttribute('aria-pressed','true');
  await expect(button(page,'East')).toHaveAttribute('aria-pressed','true');
  await expect(button(page,'East')).toBeEnabled();
  // Exercise the browser countdown without a ten-minute wait. The SQL
  // expiry test separately verifies real server-side freezing and denial.
  await page.clock.fastForward(601000);
  await expect(page.getByText('2 questions submitted')).toBeVisible();
  await page.clock.fastForward(5000);
  const submitted=await response(key,student);
  expect(submitted).toMatchObject([{quiz_answers:[1,1],revision:1,grade:null}]);
  expect((await rows(attempt(other,key))).answers).toBeNull();
  expect((await attempt(other,key,'start')).error).toBeTruthy();
  expect(await response(key,student)).toEqual(submitted);
});
