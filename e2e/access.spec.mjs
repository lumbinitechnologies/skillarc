import { test, expect, signIn } from './roles.mjs';
import { asUser, fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

test('shared-approved-recovery-boundaries recovery link, invalid session and single use', async ({
  page, browser,
}) => {
  await page.goto('/auth/login');
  const link = page.getByRole('link', { name: 'Forgot password?' });
  await link.focus();
  await link.press('Enter');
  await expect(page).toHaveURL('/auth/forgot-password');
  await expect(page.getByRole('button', { name: 'Send reset link' })).toBeVisible();
  await page.goto('/auth/reset-password');
  await expect(page.getByText(/No active reset session detected/)).toBeVisible();
  await page.goto('/auth/callback-finish?type=recovery#error=access_denied&error_description=Link%20expired');
  await expect(page.getByText('Verification failed: Link expired')).toBeVisible();
  await page.goto('/dashboard/student');
  await expect(page).toHaveURL(/\/auth\/login/);

  // Local Auth generates a real one-use token without delivering mail. Keep the
  // callback query out of browser screenshots, assertions and diagnostic URLs.
  const email = 'withdrawn@skillarc-fixtures.invalid';
  const { data, error } = await fixtures().auth.admin.generateLink({ type: 'recovery', email });
  expect(error).toBeNull();
  const callback = '/auth/callback?type=recovery&token_hash=' + encodeURIComponent(data.properties.hashed_token);
  const redeem = async (tab) => {
    const res = await tab.request.get(callback, { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    return new URL(res.headers().location).pathname;
  };
  expect(await redeem(page)).toBe('/auth/reset-password');
  await page.goto('/auth/reset-password');
  await expect(page.getByPlaceholder('Enter a new password')).toBeVisible();
  await expect(page.getByText(email, { exact: false })).toBeVisible();
  const fresh = await browser.newPage();
  try {
    expect(await redeem(fresh)).toBe('/auth/login');
    await fresh.goto('/auth/reset-password');
    await expect(fresh.getByText(/No active reset session detected/)).toBeVisible();
  } finally {
    await fresh.close();
  }
});

test('faculty-reject-leave current advisor rejection persists for the applicant', async ({
  page, login, browser,
}) => {
  const db = fixtures();
  const id = fixtureId(352);
  const read = () => rows(db.from('leave_applications').select('status,approved_by,approved_at,advisor_id')
    .eq('id', id).single());
  const before = await read();
  expect(before.status).toBe('PENDING');
  await login('faculty-unconfigured', '/dashboard/faculty/attendance');
  await page.getByRole('button', { name: /Student Leave Requests/ }).click();
  await expect(page.getByText('[Synthetic v1] student-unconfigured', { exact: true })).toBeVisible();
  await expect(page.getByText('SYN-student-unconfigured', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reject Leave' }).click();
  await expect(page.getByRole('status').filter({ hasText: /leave application rejected/i })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /Student Leave Requests/ }).click();
  await page.getByRole('button', { name: 'Rejected (1)' }).click();
  await expect(page.getByText(/Example leave/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve Leave' })).toHaveCount(0);
  const after = await read();
  expect(after).toMatchObject({ status: 'REJECTED', approved_by: before.advisor_id });
  expect(Date.parse(after.approved_at)).toBeGreaterThan(0);
  const student = await browser.newPage();
  try {
    await signIn(student, 'student-unconfigured', '/dashboard/student/attendance');
    await student.getByRole('button', { name: 'Leave Application', exact: true }).click();
    await expect(student.getByText('Rejected', { exact: true })).toBeVisible();
    await expect(student.getByText(/Example leave/)).toBeVisible();
  } finally {
    await student.close();
  }
});

test('faculty-advisor-leave-identities distinguish two learners without granting teaching roster access', async ({ page, login }) => {
  const db = fixtures();
  const section = fixtureId(103);
  const campus = fixtureId(100);
  const advisor = process.env.WEB_UNASSIGNED;
  const learners = [process.env.WEB_JUNIOR, process.env.WEB_SENIOR];
  const ids = [fixtureId(1851), fixtureId(1852), fixtureId(1853)];
  const reason = 'Synthetic identical advisor request';
  const laterReason = 'Synthetic later request without registration';
  const day = offset => new Date(Date.now() + offset*86400000).toISOString().slice(0,10);
  const status = id => rows(db.from('leave_applications').select('status').eq('id',id).single());
  const previous = await rows(db.from('sections').select('faculty_advisor_id').eq('id',section).single());
  const senior = () => db.from('students').select('registration_number').eq('id',learners[1]).single();
  const oldRegistration = await rows(senior());
  const setRegistration = registration_number => rows(db.from('students').update({registration_number}).eq('id',learners[1]));
  const appointment = id => rows(db.from('sections').update({faculty_advisor_id:id}).eq('id',section));
  const review = () => page.getByRole('button', {name:/Student Leave Requests/}).click();

  try {
    await appointment(advisor);
    await setRegistration(null);
    await rows(db.from('leave_applications').insert(ids.map((id,index) => ({
      id, institution_id:campus, section_id:section, student_id:learners[index === 0 ? 0 : 1],
      advisor_id:advisor, from_date:day(2+index), to_date:day(2+index),
      reason:index === 2 ? laterReason : reason, status:'PENDING',
    }))));
    const teacher = await asUser('unassigned');
    expect(await rows(teacher.from('students').select('id').in('id',learners))).toEqual([]);
    await login('unassigned','/dashboard/faculty/attendance');
    await review();
    await expect(page.getByRole('heading',{name:'[Synthetic] junior',exact:true})).toBeVisible();
    await expect(page.getByText('SYN-junior',{exact:true})).toBeVisible();
    await expect(page.getByText('Student ID '+learners[1],{exact:true})).toHaveCount(2);
    await expect(page.getByText(reason)).toHaveCount(2);
    const decide = (requestReason, action) => page.locator('div').filter({
      has: page.getByRole('heading',{name:'[Synthetic] senior',exact:true}),
      hasText: requestReason,
    }).filter({has:page.getByRole('button',{name:action,exact:true})}).last()
      .getByRole('button',{name:action,exact:true}).click();
    await decide(reason,'Approve Leave');
    await expect.poll(() => status(ids[1])).toEqual({status:'APPROVED'});
    await decide(laterReason,'Reject Leave');
    await expect.poll(() => status(ids[2])).toEqual({status:'REJECTED'});
    await appointment(previous.faculty_advisor_id);
    await page.reload();
    await review();
    await expect(page.getByText(reason)).toHaveCount(0);
    expect(await status(ids[0])).toEqual({status:'PENDING'});
  } finally {
    await appointment(previous.faculty_advisor_id);
    await setRegistration(oldRegistration.registration_number);
    await rows(db.from('leave_applications').delete().in('id',ids));
  }
});
