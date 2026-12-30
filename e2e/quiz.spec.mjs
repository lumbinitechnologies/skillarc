import { test, expect } from './roles.mjs';
import { asUser, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

test('QZ-01 partial credit survives reload', async ({ page, login }) => {
  await login('student-au');
  await page.goto('/dashboard/student/subjects/' + fixtureId(204) + '/assignments/' + fixtureId(241));
  await page.getByRole('button', { name: /Start Quiz/ }).click();
  await page.getByRole('button', { name: /Queue/ }).click();
  await page.getByRole('button', { name: /Four/ }).click();
  await page.getByRole('button', { name: 'Submit Exam Answers' }).click();
  await page.getByRole('button', { name: 'Submit Quiz', exact: true }).click();
  await expect(page.getByRole('heading',{name:'Awaiting publication'})).toBeVisible();
  await page.reload();
  await expect(page.getByText('2 questions submitted')).toBeVisible();
  await expect(page.getByText(/^50\s*\/\s*100$/)).toHaveCount(0);
  const learner = await asUser('student-au');
  const instructor = await asUser('faculty-au');
  const work = await rows(learner.from('submissions').select('id,student_id,grade,feedback,status')
    .eq('assignment_id',fixtureId(241)).single());
  expect(work).toMatchObject({grade:null,feedback:null,status:'pending'});
  const drafts = await rows(instructor.rpc('academic_result_history',{p_subject:fixtureId(204)}));
  expect(drafts.filter(row=>row.target_id===work.id)).toMatchObject([{score:50,automatic:true,action:'draft'}]);
  await rows(instructor.rpc('change_academic_results',{p_changes:[{
    kind:'submission',target_id:work.id,student_id:work.student_id,work_revision:1,expected:1,action:'publish',
  }]}));
  await page.reload();
  await expect(page.getByRole('heading',{name:'Quiz Evaluation Completed'})).toBeVisible();
  await expect(page.getByRole('button',{name:/Start Quiz/})).toHaveCount(0);
  await expect(page.getByText(/^50\s*\/\s*100$/).first()).toBeVisible();
});
