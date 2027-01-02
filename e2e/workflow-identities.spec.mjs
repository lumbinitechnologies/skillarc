import { test, expect, signIn } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { followSetup, messages } from './mail.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const campus = fixtureId(100);
const org = fixtureId(1);
const sample = name => name + '@skillarc-fixtures.invalid';
const invite = (page, email, role = 'FACULTY', details = {}) =>
  page.request.post('/api/invite-user', { data: { email, role, institutionId: campus, organizationId: org, ...details } });
const upload = (page, entity, records) =>
  page.request.post('/api/bulk-import', { data: { entity, institution_id: campus, rows: records } });
const users = email => rows(fixtures().from('users').select('id,role,name,email,institution_id,organization_id,department_id,is_active').eq('email', email));
const student = id => rows(fixtures().from('students').select('id,section_id,program_id,semester,registration_number').eq('id', id).single());
const sent = async email => (await messages(email)).length;

test('campus-invite-authority only campus administrators invite supported roles, responses omit action links and resends preserve placement', async ({
  login, page,
}) => {
  await login('admin');
  const email = sample('invited-faculty');
  await page.getByRole('button', { name: 'Invite Member' }).click();
  const modal = page.getByRole('dialog');
  await modal.getByLabel('Email Address').fill(email);
  await modal.getByRole('combobox', { name: 'Select Role' }).selectOption('FACULTY');
  const created = page.waitForResponse(r => r.url().endsWith('/api/invite-user'));
  await modal.getByRole('button', { name: 'Send Invite' }).click();
  const response = await created;
  expect(response.status()).toBe(200);
  const result = await response.json();
  expect.soft(Object.keys(result)).not.toContain('actionLink');
  expect(await users(email)).toMatchObject([{ institution_id: campus, organization_id: org, role: 'FACULTY' }]);
  await expect.poll(() => sent(email)).toBe(1);
});

test('invitation-role-boundaries deny unrelated requests and preserve enrolment when reissuing', async ({ login, page, browser }) => {
  await login('admin');
  const existing = sample('neighbor');
  const [profile] = await users(existing);
  const before = await student(profile.id);
  const resend = await invite(page, existing, 'STUDENT');
  expect.soft(resend.status()).toBe(200);
  expect.soft(Object.keys(await resend.json())).not.toContain('actionLink');
  expect.soft(await users(existing)).toEqual([profile]);
  expect.soft(await student(profile.id)).toEqual(before);
  expect.soft((await invite(page, existing, 'FACULTY')).status()).toBe(409);
  expect.soft(await users(existing)).toEqual([profile]);
  expect.soft(await student(profile.id)).toEqual(before);
  const foreign = sample('faculty-au');
  const previous = await users(foreign);
  const inboxBeforeDeniedInvite = await messages(foreign);
  expect.soft((await invite(page, foreign)).status()).toBe(409);
  expect.soft(await users(foreign)).toEqual(previous);
  expect.soft(await messages(foreign)).toEqual(inboxBeforeDeniedInvite);
  const restricted = sample('blocked-invite');
  expect.soft((await invite(page, restricted, 'INSTITUTION_ADMIN')).status()).toBe(403);
  expect.soft((await invite(page, restricted, 'FACULTY', { institutionId: fixtureId(200), organizationId: fixtureId(2) })).status()).toBe(403);
  expect.soft(await users(restricted)).toEqual([]);
  for (const account of ['student','admin-au','hod','program-head']) {
    const tab = await browser.newPage();
    try {
      await signIn(tab, account);
      const address = sample('invite-by-' + account);
      expect.soft((await invite(tab, address)).status(), account).toBe(403);
      expect.soft(await users(address)).toEqual([]);
      expect.soft(await sent(address)).toBe(0);
    } finally {
      await tab.close();
    }
  }
});

test('campus-mixed-identities validate student, guardian and staff relationships before delivery and retry without duplicate invites', async ({
  page, login,
}) => {
  await login('admin');
  const suffix = 'identity';
  const entry = { name: 'Synthetic Learner', email: sample(suffix), registration_number: 'SYN-ROSTER-TEST',
    program_name: '[Synthetic v1] Applied Computing', section_name: '[Synthetic v1] Section A', semester: '1',
    parent_name: 'Fictional Guardian', parent_email: sample('guardian-' + suffix), parent_relationship: 'Guardian' };
  const invalid = { ...entry, email: sample('invalid-' + suffix), section_name: 'Missing section',
    registration_number: 'SYN-ROSTER-BAD', parent_email: sample('invalid-guardian') };
  const studentRows = [entry, invalid, { ...entry, email: entry.email.toUpperCase() },
    { name: 'Invalid Contact', email: 'invalid' }, { ...entry, registration_number: 'SYN-E', email: sample('foreign-parent'), parent_email: sample('student-au') }];
  const first = await (await upload(page, 'students', studentRows)).json();
  expect.soft(first).toMatchObject({ createdCount: 1, skippedCount: 1, failedRows: 3 });
  for (const n of [3,5,6]) expect.soft(first.warnings?.some(line => line.startsWith('Row ' + n + ' '))).toBe(true);
  const [learner] = await users(entry.email);
  expect(learner).toMatchObject({ role: 'STUDENT', institution_id: campus });
  const record = await student(learner.id);
  expect.soft(record).toMatchObject({ program_id: fixtureId(102), section_id: fixtureId(103), semester: 1,
    registration_number: entry.registration_number });
  const [parent] = await users(entry.parent_email);
  expect(parent).toMatchObject({ role: 'PARENT', institution_id: campus });
  const links = () => rows(fixtures().from('parent_student_relations')
    .select('student_id,parent_id').eq('student_id',learner.id));
  expect.soft(await links()).toEqual([{ student_id: learner.id, parent_id: parent.id }]);
  const retry = await (await upload(page, 'students', studentRows)).json();
  expect.soft(retry).toMatchObject({ createdCount: 0, skippedCount: 2, failedRows: 3 });
  expect.soft(await student(learner.id)).toEqual(record);
  expect.soft(await links()).toEqual([{ student_id: learner.id, parent_id: parent.id }]);
  for (const address of [entry.email,entry.parent_email]) expect.soft(await sent(address)).toBe(1);
  for (const address of [invalid.email,invalid.parent_email,sample('foreign-parent')]) {
    expect.soft(await users(address)).toEqual([]);
    expect.soft(await sent(address)).toBe(0);
  }
  const faculty = { name: 'Synthetic Lecturer', email: sample('new-lecturer'),
    employee_id: 'LAB-EMP', department_name: '[Synthetic v1] Computing', role: 'FACULTY' };
  const facultyRows = [faculty, { ...faculty, email: sample('bad-lecturer'), department_name: 'Unknown Department' }, faculty];
  expect.soft(await (await upload(page, 'faculty', facultyRows)).json())
    .toMatchObject({ createdCount: 1, skippedCount: 1, failedRows: 1 });
  expect.soft(await (await upload(page, 'faculty', facultyRows)).json())
    .toMatchObject({ createdCount: 0, skippedCount: 2, failedRows: 1 });
  const [teacher] = await users(faculty.email);
  expect(teacher).toMatchObject({ role: 'FACULTY', institution_id: campus, department_id: fixtureId(101) });
  expect.soft(await sent(faculty.email)).toBe(1);
  expect.soft(await users(sample('bad-lecturer'))).toEqual([]);
  expect.soft(await rows(fixtures().from('staff').select('employee_id').eq('id',teacher.id)))
    .toEqual([{ employee_id: 'LAB-EMP' }]);
  const guardian = { name: 'Second Guardian', email: sample('second-guardian'), student_email: entry.email, relationship: 'Guardian' };
  const parentRows = [guardian, guardian, { ...guardian, email: sample('wrong-guardian'), student_email: sample('student-au') }];
  expect.soft(await (await upload(page, 'parents', parentRows)).json())
    .toMatchObject({ createdCount: 1, skippedCount: 1, failedRows: 1 });
  expect.soft(await (await upload(page, 'parents', parentRows)).json())
    .toMatchObject({ createdCount: 0, skippedCount: 2, failedRows: 1 });
  expect.soft(await links()).toHaveLength(2);
  expect.soft(await sent(guardian.email)).toBe(1);
  expect.soft(await users(sample('wrong-guardian'))).toEqual([]);
});

test('campus-member-forms validate foreign keys and guardian identity before editing or inviting', async ({ page, login, browser }) => {
  await login('admin');
  const create = (kind, data) => page.request.post('/api/' + kind, {
    data: { institution_id: campus, name: 'Synthetic Account', ...data },
  });
  const foreign = sample('foreign-placement');
  expect.soft((await create('students', { email: foreign, section_id: fixtureId(203), program_id: fixtureId(102) })).status()).toBe(400);
  const wrongDept = sample('foreign-department');
  expect.soft((await create('faculty', { email: wrongDept, department_id: fixtureId(201) })).status()).toBe(400);
  for (const address of [foreign, wrongDept]) {
    expect.soft(await users(address)).toEqual([]);
    expect.soft(await sent(address)).toBe(0);
  }
  const email = sample('direct-learner');
  const guardian = sample('direct-guardian');
  const body = { email, section_id: fixtureId(103), registration_number: 'FORM-14',
    parentEmail: guardian, parentName: 'Synthetic Guardian', parentRelationship: 'Mother' };
  const first = await create('students', body);
  expect(first.ok()).toBe(true);
  const [profile] = await users(email);
  const placement = await student(profile.id);
  expect.soft(placement).toMatchObject({ section_id: fixtureId(103), program_id: fixtureId(102), semester: 1 });
  const [parent] = await users(guardian);
  const relation = () => rows(fixtures().from('parent_student_relations')
    .select('parent_id,student_id,relationship').eq('student_id',profile.id));
  expect.soft(await relation()).toEqual([{ parent_id: parent.id, student_id: profile.id, relationship: 'Mother' }]);
  expect.soft((await create('students', body)).status()).toBe(409);
  for (const address of [email, guardian]) expect.soft(await sent(address)).toBe(1);
  const badEdit = await page.request.put('/api/students/' + profile.id, {
    data: { name: 'Invalid change', section_id: fixtureId(203), parentName: 'Existing member', parentEmail: sample('student-au') },
  });
  expect.soft([400, 409]).toContain(badEdit.status());
  expect.soft(await student(profile.id)).toEqual(placement);
  expect.soft(await users(email)).toEqual([profile]);
  expect.soft(await relation()).toHaveLength(1);
  const tab = await browser.newPage();
  try {
    await signIn(tab, 'admin-au');
    const response = await tab.request.post('/api/parents', {
      data: { institution_id: fixtureId(200), name: 'Wrong campus', email: guardian },
    });
    expect.soft(response.status()).toBe(409);
    expect.soft(await users(guardian)).toEqual([parent]);
    expect.soft(await relation()).toHaveLength(1);
  } finally { await tab.close(); }
  const staffEmail = sample('direct-lecturer');
  const staff = await create('faculty', { email: staffEmail.toUpperCase(), department_id: fixtureId(101), employee_id: 'FORM-L' });
  expect.soft(staff.ok()).toBe(true);
  expect.soft(await users(staffEmail)).toMatchObject([{ role: 'FACULTY', department_id: fixtureId(101) }]);
  expect.soft(await sent(staffEmail)).toBe(1);
  const [teacher] = await users(staffEmail);
  expect.soft((await page.request.put('/api/faculty/' + teacher.id,
    { data: { department_id: fixtureId(201), name: 'Wrong department' } })).status()).toBe(400);
  expect.soft(await users(staffEmail)).toEqual([teacher]);
  const standalone = sample('standalone-parent');
  expect.soft((await create('parents', { email: standalone, password: 'administrator-chosen' })).status()).toBe(400);
  expect.soft(await users(standalone)).toEqual([]);
  expect.soft((await create('parents', { email: standalone })).ok()).toBe(true);
  expect.soft(await users(standalone)).toMatchObject([{ role: 'PARENT', institution_id: campus }]);
  expect.soft(await sent(standalone)).toBe(1);
});

test('campus-direct-onboarding-disabled suppress creation controls and reject new students through every entry point', async ({ login, page }) => {
  await login('admin-au');
  const institution_id = fixtureId(200);
  const email = sample('disabled-onboarding');
  const data = { email, name: 'Synthetic Learner', institution_id };
  const direct = await page.request.post('/api/students', { data });
  expect.soft(direct.status()).toBe(403);
  const bulk = await page.request.post('/api/bulk-import', { data: { entity: 'students', institution_id, rows: [data] } });
  expect.soft(bulk.status()).toBe(403);
  const result = await invite(page, email, 'STUDENT', { institutionId: institution_id, organizationId: fixtureId(2) });
  expect.soft(result.status()).toBe(403);
  expect.soft(await users(email)).toEqual([]);
  expect.soft(await sent(email)).toBe(0);
  await page.getByRole('button', { name: 'Invite Member' }).click();
  await expect.soft(page.getByRole('dialog').getByRole('option', { name: 'Student' })).toHaveCount(0);
  await page.goto('/dashboard/institution-admin/students');
  await expect(page.getByRole('heading', { name: 'Students', exact: true })).toBeVisible();
  await expect.soft(page.getByRole('button', { name: /New Student|Import CSV/ })).toHaveCount(0);
});

test('shared-invitation-and-delivery new guardian completes setup, recovers with one-use local mail and signs in again', async ({
  login, page, browser,
}) => {
  await login('admin');
  const email = sample('invite-journey');
  const response = await page.request.post('/api/parents', { data: {
    name: 'Synthetic Guardian', email, institution_id: campus,
  } });
  expect(response.ok()).toBe(true);
  const [invitation] = await messages(email);
  const guardian = await browser.newPage();
  const recovery = await browser.newPage();
  const returning = await browser.newPage();
  try {
    const password = process.env.WEB_TEST_PASSWORD;
    await followSetup(guardian, invitation, 'invite');
    await guardian.getByPlaceholder('Create a password').fill(password);
    await guardian.getByPlaceholder('Re-enter your password').fill(password + 'X');
    await guardian.getByRole('button', { name: 'Set password and continue' }).click();
    await expect(guardian.getByText('Passwords do not match.')).toBeVisible();
    await guardian.getByPlaceholder('Re-enter your password').fill(password);
    await guardian.getByRole('button', { name: 'Set password and continue' }).click();
    await expect(guardian).toHaveURL('/dashboard/parent');
    await guardian.reload();
    await expect(guardian.getByRole('button', { name: /Log out/ }).first()).toBeVisible();

    await recovery.goto('/auth/forgot-password');
    await recovery.getByPlaceholder('institutional.email@edu.com').fill(email);
    const sentResponse = recovery.waitForResponse(r => r.url().endsWith('/api/auth/forgot-password'));
    await recovery.getByRole('button', { name: 'Send reset link' }).click();
    await expect(recovery.getByText('Reset link sent')).toBeVisible();
    const unknown = sample('absent-member');
    const absent = await recovery.request.post('/api/auth/forgot-password', { data: { email: unknown } });
    expect(await absent.json()).toEqual(await (await sentResponse).json());
    expect(await sent(unknown)).toBe(0);
    await expect.poll(() => sent(email)).toBe(2);
    await followSetup(recovery, (await messages(email))[1], 'recovery');
    const replacement = password + 'Z9';
    await recovery.getByPlaceholder('Enter a new password', { exact: true }).fill(replacement);
    await recovery.getByPlaceholder('Re-enter your new password').fill(replacement);
    await recovery.getByRole('button', { name: 'Update password' }).click();
    await expect(recovery).toHaveURL('/dashboard/parent');

    await returning.goto('/auth/login');
    await returning.getByPlaceholder('institutional.email@edu.com').fill(email);
    await returning.getByPlaceholder('Enter your password').fill(replacement);
    await returning.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(returning).toHaveURL('/dashboard/parent');
  } finally {
    await Promise.all([guardian, recovery, returning].map(tab => tab.close()));
  }
});

test('shared-inactive-and-ended-session apply live account suspension to an existing tab and deny access after session loss', async ({
  browser,
}) => {
  for (const [account, route] of [
    ['unlinked', 'parent'], ['unassigned', 'faculty'], ['intake-officer', 'institution-admin'],
  ]) {
    const tab = await browser.newPage();
    const [profile] = await users(sample(account));
    const active = async value => rows(fixtures().from('users')
      .update({ is_active: value }).eq('id', profile.id).select('id').single());
    try {
      await signIn(tab, account);
      const path = '/dashboard/' + route;
      const status = async () => (await tab.request.get('/api/auth/profile')).status();
      expect(await status()).toBe(200);
      await active(false);
      expect.soft(await status(), account + ' after deactivation').toBe(403);
      const response = await tab.request.get(path, { maxRedirects: 0 });
      expect.soft([303, 307, 308].includes(response.status()), account + ' no page response').toBe(true);
      const target = new URL(response.headers().location || '/', tab.url());
      expect.soft(target.pathname, account + ' inactive destination').toBe('/auth/inactive');
      const blocked = await tab.request.get('/api/students');
      expect.soft(blocked.status()).toBe(403);
      expect.soft((await users(profile.email))[0].is_active).toBe(false);
      await active(true);
      await tab.goto(path);
      await expect(tab.getByRole('button', { name: /Log out/ }).first()).toBeVisible();
      await tab.context().clearCookies();
      expect(await status()).toBe(401);
      expect((await tab.request.get('/api/students')).status()).toBe(401);
      await tab.reload();
      await expect(tab).toHaveURL(/\/auth\/login/);
      await expect(tab.getByRole('button', { name: /Log out/ })).toHaveCount(0);
    } finally {
      await active(profile.is_active);
      await tab.close();
    }
  }
});

test('institution-admin-parent-access suspend and restore the same parent account and links', async ({ page, login, browser }) => {
  const db = fixtures();
  const parent = process.env.WEB_GUARDIAN;
  const request = '/api/parents/' + parent;
  const profile = () => rows(db.from('users').select('id,is_active,membership_revision').eq('id', parent).single());
  const links = () => rows(db.from('parent_student_relations').select('id,student_id,relationship').eq('parent_id', parent).order('id'));
  const original = await profile();
  const relationships = await links();
  expect(relationships.length).toBeGreaterThan(0);
  const family = await browser.newPage();
  try {
    await signIn(family, 'guardian', '/dashboard/parent');
    await expect(family).toHaveURL('/dashboard/parent');
    await page.setViewportSize({ width: 390, height: 844 });
    await login('admin', '/dashboard/institution-admin/parents');
    await page.getByPlaceholder('Search by name or email…').fill(sample('guardian'));
    const department = page.getByRole('combobox').filter({ has: page.getByRole('option', { name: 'All Departments' }) });
    await department.selectOption(fixtureId(101));
    const children = page.getByRole('button', { name: 'Linked students for [Synthetic] guardian', exact: true });
    await children.click();
    const learner = page.getByText('[Synthetic v1] student', { exact: true });
    await expect(learner).toBeVisible();
    const suspend = page.getByRole('button', { name: 'Suspend access for [Synthetic] guardian', exact: true });
    const restore = page.getByRole('button', { name: 'Restore access for [Synthetic] guardian', exact: true });
    await expect(suspend).toHaveCount(1);
    expect((await family.request.patch(request, { data: { active: false, revision: original.membership_revision } })).status()).toBe(403);
    await suspend.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(restore).toBeVisible();
    await expect(department).toHaveValue(fixtureId(101));
    await expect(learner).toBeVisible();
    const disabled = await profile();
    expect(disabled).toEqual({ ...original, is_active: false, membership_revision: original.membership_revision + 1 });
    expect(await links()).toEqual(relationships);
    expect((await family.request.get('/api/auth/profile')).status()).toBe(403);
    expect((await page.request.patch(request, { data: { active: true, revision: original.membership_revision } })).status()).toBe(409);
    await restore.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(suspend).toBeVisible();
    await expect(department).toHaveValue(fixtureId(101));
    await expect(learner).toBeVisible();
    await family.goto('/dashboard/parent');
    await expect(family).toHaveURL('/dashboard/parent');
    expect((await family.request.get('/api/auth/profile')).status()).toBe(200);
    expect(await profile()).toEqual({ ...original, membership_revision: original.membership_revision + 2 });
    expect(await links()).toEqual(relationships);
    expect((await db.auth.admin.getUserById(parent)).data.user?.id).toBe(parent);
    const events = await rows(db.from('audit_logs').select('action').eq('entity_id', parent)
      .in('action', ['parent_access_suspended','parent_access_restored']));
    expect(events.map(event => event.action).sort()).toEqual(['parent_access_restored','parent_access_suspended']);
  } finally {
    await rows(db.from('users').update({ is_active: original.is_active }).eq('id', parent));
    await family.close();
  }
});

test('campus-member-provisioning-retry recover the same staff identity after Auth acknowledgement is lost', async ({page,login}) => {
  const db = fixtures();
  const actor = (await users(sample('admin')))[0];
  const email = sample('interrupted-lecturer');
  const name = 'Synthetic interrupted lecturer';
  await login('admin');

  const descriptor = {
    source:'import', role:'FACULTY', email, name, phone:null,
    faculty:{department:null, employee:'REC-EMP', builder:true},
    placement:null, guardian:null, child:null, relationship:null,
  };
  const reservation = await rows(db.rpc('provision_campus_identity', {
    p_actor:actor.id, p_organization:org, p_institution:campus, p_details:descriptor,
  }));
  const created = await db.auth.admin.generateLink({
    type:'invite', email, options:{data:{campus_reservation:reservation.binding}},
  });
  expect(created.error).toBe(null);
  expect(await users(email)).toEqual([]);
  expect(await sent(email)).toBe(0);

  const entry = { name, email, role:'FACULTY', employee_id:'REC-EMP', is_timetable_builder:'yes' };
  const conflicting = await upload(page,'faculty',[{...entry,employee_id:'OTHER-EMP'}]);
  expect(await conflicting.json()).toMatchObject({createdCount:0,failedRows:1});
  expect(await users(email)).toEqual([]);
  const recovered = await upload(page,'faculty',[entry]);
  expect(await recovered.json()).toMatchObject({createdCount:1,failedRows:0});
  const [staff] = await users(email);
  expect(staff.id).toBe(created.data.user.id);
  expect(await rows(db.from('staff').select('employee_id').eq('id',staff.id))).toEqual([{employee_id:'REC-EMP'}]);
  const grants = await rows(db.from('user_permissions').select('permissions!inner(name)').eq('user_id',staff.id).eq('permissions.name','timetable_builder'));
  expect(grants).toHaveLength(1);
  expect(await sent(email)).toBe(1);
  const repeat = await upload(page,'faculty',[entry]);
  expect(await repeat.json()).toMatchObject({createdCount:0,skippedCount:1,failedRows:0});
  expect(await users(email)).toEqual([staff]);
  expect(await sent(email)).toBe(1);
});
