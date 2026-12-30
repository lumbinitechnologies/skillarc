import { test, expect, signIn } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const institution_id = fixtureId(100);
const adminPath = '/dashboard/institution-admin/';
const named = (table, name) => rows(fixtures().from(table).select('*').eq('name', name));

test('institution-admin-departments-and-programs create, edit, validate and enforce ownership', async ({
  page, login, browser,
}) => {
  const departments = '/api/departments';
  const programs = '/api/programs';
  const original = 'Synthetic architecture';
  const name = original + ' revised';
  const degree = 'Synthetic urban planning';
  await login('admin', adminPath + 'departments');
  await page.getByPlaceholder(/^(Department|Stream) name/).fill(original);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: original });
  await row.getByRole('button', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: /^(Department|Stream) name/ }).fill(name);
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(row).toContainText(name);
  await expect(row).toBeVisible();
  await page.reload();
  await expect(row).toBeVisible();
  const [department] = await named('departments', name);
  expect(department.institution_id).toBe(institution_id);
  const data = { name: degree, department_id: department.id, institution_id };
  const created = await page.request.post(programs, { data });
  expect(created.ok()).toBe(true);
  const program = await created.json();
  const endpoint = programs + '/' + program.id;
  const revised = degree + ' 2';
  const edit = await page.request.put(endpoint, { data: { name: revised } });
  expect(edit.ok()).toBe(true);
  await page.goto(adminPath + 'programs');
  await expect(page.getByText(revised, { exact: true }).first()).toBeVisible();
  const invalid = { ...data, name: 'Synthetic invalid dependency', department_id: fixtureId(201) };
  const other = await browser.newPage();
  try {
    await signIn(other, 'admin-au');
    const foreign = await other.request.put(endpoint, { data: { name: 'Wrong campus' } });
    expect.soft(foreign.status()).toBe(403);
    expect.soft(await named('programs', revised)).toMatchObject([{ id: program.id }]);
    const wrongParent = await page.request.post(programs, { data: invalid });
    expect.soft(wrongParent.status()).toBe(403);
    expect.soft(await named('programs', invalid.name)).toEqual([]);
    const duplicate = await page.request.post(departments, { data: { name: '  ' + name + ' ', institution_id } });
    expect.soft(duplicate.status()).toBe(409);
    expect.soft(await named('departments', name)).toHaveLength(1);
    expect((await page.request.post(programs, { data: { ...data, name: revised } })).status()).toBe(409);
    expect((await other.request.put(departments + '/' + department.id, { data: { name: 'Foreign' } })).status()).toBe(403);
    const remove = await other.request.delete(departments + '/' + department.id);
    expect.soft(remove.status()).toBe(403);
    expect((await other.request.delete(endpoint)).status()).toBe(403);
    expect(await named('programs', revised)).toMatchObject([{ id: program.id }]);
    expect.soft(await named('departments', name)).toHaveLength(1);
  } finally {
    await other.close();
  }
});

test('institution-admin-faculty-assignments grant, reject foreign subjects and revoke teaching', async ({
  page, login, browser,
}) => {
  const facultyId = process.env.WEB_UNASSIGNED;
  const subject = fixtureId(104);
  const course = '/dashboard/faculty/subjects/' + subject;
  const staff = await browser.newPage();
  const api = '/api/faculty-subjects';
  const assign = (subjectIds) => page.request.post(api, { data: { facultyId, subjectIds } });
  const current = () => rows(fixtures().from('faculty_subjects').select('subject_id').eq('faculty_id', facultyId));
  await login('admin');
  try {
    await signIn(staff, 'unassigned', course);
    await expect(staff).toHaveURL('/dashboard/faculty/subjects');
    expect((await assign([subject, subject])).ok()).toBe(true);
    expect(await current()).toEqual([{ subject_id: subject }]);
    await staff.goto(course);
    await expect(staff).toHaveURL(course);
    await expect(staff.getByText(/Data structures and practical problem solving/).first()).toBeVisible();
    expect((await assign([fixtureId(204)])).status()).toBe(400);
    expect(await current()).toEqual([{ subject_id: subject }]);
    expect((await assign([])).ok()).toBe(true);
    expect(await current()).toEqual([]);
    await staff.reload();
    await expect(staff).toHaveURL('/dashboard/faculty/subjects');
  } finally {
    await staff.close();
    await assign([]);
  }
});

test('institution-admin-campus-setup configure the academic catalog and refuse other campuses', async ({
  page, login, browser,
}) => {
  await login('admin');
  const settings = '/api/timetable/settings';
  const before = (await (await page.request.get(settings)).json()).academic_time_zone;
  const timezone = 'Asia/Singapore';
  const update = { academic_time_zone: timezone };
  const campusZone = async () => (await rows(fixtures().from('institutions')
    .select('academic_time_zone').eq('id', institution_id)))[0].academic_time_zone;
  expect(before).toBe('Asia/Kolkata');
  const program_id = fixtureId(710);
  const section = { name: 'Synthetic evening studio', semester: 2, program_id, institution_id };
  const subject = { name: 'Synthetic typography', code: 'ART202', semester: 2,
    program_id, institution_id, credits: 3, subject_type: 'THEORY' };
  const other = await browser.newPage();
  try {
    await signIn(other, 'admin-au');
    expect((await page.request.patch(settings, { data: update })).ok()).toBe(true);
    await page.reload();
    expect((await (await page.request.get(settings)).json()).academic_time_zone).toBe(timezone);
    expect(await campusZone()).toBe(timezone);
    const attempt = await other.request.patch(settings, { data: { institution_id, academic_time_zone: before } });
    expect(attempt.status()).toBe(400);
    expect(await campusZone()).toBe(timezone);
    expect((await page.request.patch(settings, { data: { academic_time_zone: before } })).ok()).toBe(true);
    expect(await campusZone()).toBe(before);
    for (const [table, data] of [['sections', section], ['subjects', subject]]) {
      const endpoint = '/api/' + table;
      const create = await page.request.post(endpoint, { data });
      expect.soft(create.ok(), table + ' created: ' + create.status()).toBe(true);
      const record = await named(table, data.name);
      expect.soft(record).toMatchObject([data]);
      const forbidden = { ...data, name: data.name + ' foreign', ...(data.code ? { code: 'ART203' } : {}) };
      expect.soft((await other.request.post(endpoint, { data: forbidden })).status()).toBe(403);
      expect.soft(await named(table, forbidden.name)).toEqual([]);
      if (record.length) {
        const url = endpoint + '/' + record[0].id;
        expect((await other.request.put(url, { data: { name: 'Foreign' } })).status()).toBe(403);
        expect((await other.request.delete(url)).status()).toBe(403);
        expect((await page.request.put(url, { data: { program_id: fixtureId(202) } })).status()).toBe(403);
        const values = table === 'subjects' ? { credits: 5 } : { faculty_advisor_id: process.env.WEB_FACULTY };
        expect((await page.request.put(url, { data: values })).ok()).toBe(true);
        expect(await named(table, data.name)).toMatchObject([{ ...data, ...values }]);
        await page.goto(adminPath + table);
        await page.reload();
        await expect(page.getByText(data.name, { exact: false }).first()).toBeVisible();
        expect((await page.request.delete(url)).ok()).toBe(true);
        expect(await named(table, data.name)).toEqual([]);
      }
    }
  } finally {
    await other.close();
    if ((await campusZone()) !== before) {
      await page.request.patch(settings, { data: { academic_time_zone: before } });
    }
  }
});
