import { test, expect, signIn } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const id = fixtureId;
const home = '/dashboard/hod/';
const dbSelect = (table, fields, key) => rows(fixtures().from(table).select(fields).eq('id', key).single());

test('hod-faculty open assigned teaching details and deny staff writes across departments and campuses', async ({
  login, page, browser,
}) => {
  const db = fixtures();
  // Temporarily move one otherwise unassigned teacher to the adjacent
  // department. Neither the staff roster nor the directory should show it.
  const other = process.env.WEB_UNASSIGNED;
  const teacher = process.env.WEB_FACULTY;
  const earlier = await dbSelect('users', 'department_id,name', other);
  const actual = await dbSelect('users', 'department_id,name', teacher);
  const move = department_id => rows(db.from('users').update({ department_id }).eq('id', other).select('id').single());
  const admin = await browser.newPage();
  try {
    await move(id(701));
    await signIn(admin, 'admin');
    const see = async tab => (await (await tab.request.get('/api/faculty?institution_id=' + id(100))).json()).map(f => f.id);
    expect(await see(admin)).toContain(other);
    await login('hod', home + 'faculty');
    const staff = page.getByRole('button', { name: /\[Synthetic v1\] faculty / });
    await expect(staff).toHaveCount(1);
    await expect(page.getByText(earlier.name, { exact: true })).toHaveCount(0);
    await expect(page.getByText('[Synthetic v1] faculty-au', { exact: true })).toHaveCount(0);
    await staff.focus();
    await staff.press('Enter');
    await expect(page.getByText(/SYN101 — .*Data structures/)).toBeVisible();
    await expect(page.getByText('Section [Synthetic v1] Section A')).toBeVisible();
    expect.soft(await staff.getAttribute('aria-expanded')).toBe('true');
    await staff.press('Space');
    await expect(page.getByText(/SYN101 — .*Data structures/)).toHaveCount(0);
    expect.soft(await staff.getAttribute('aria-expanded')).toBe('false');
    expect(await see(page)).toContain(teacher);
    expect(await see(page)).not.toContain(other);
    for (const fk of [teacher, other]) {
      const denied = await page.request.put('/api/faculty/' + fk, { data: { name: 'Out of scope' } });
      expect(denied.status()).toBe(403);
    }
    expect(await dbSelect('users', 'name,department_id', teacher)).toEqual(actual);
    expect(await dbSelect('users', 'name,department_id', other)).toEqual({ ...earlier, department_id: id(701) });
    await move(earlier.department_id);
    await page.reload();
    await expect(page.getByText(earlier.name, { exact: true })).toBeVisible();
  } finally {
    await move(earlier.department_id);
    await admin.close();
  }
});

test('hod-sections review section placement, advisor and separate class and attendance counts within the department', async ({
  login, page,
}) => {
  const db = fixtures();
  const extraMark = id(976);
  const lateMark = id(977);
  // Multiple students in the same class must not turn one class into two.
  const session = await dbSelect('attendance_sessions', 'id,section_id', id(150));
  expect(session.section_id).toBe(id(103));
  await rows(db.from('attendance_records').insert([
    { id: extraMark, session_id: session.id, student_id: process.env.WEB_JUNIOR, status: 'ABSENT' },
    { id: lateMark, session_id: session.id, student_id: process.env.WEB_SENIOR, status: 'LATE' },
  ]));
  try {
    await login('hod', home + 'sections');
    const sectionName = 'Section [Synthetic v1] Section A';
    await expect(page.getByRole('heading', { name: sectionName, exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Design studio/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Section B/ })).toHaveCount(0);
    await expect(page.getByText('[Synthetic v1] faculty', { exact: true })).toBeVisible();
    const learners = await rows(db.from('students').select('id').eq('section_id',id(103)));
    expect.soft(await page.getByText(learners.length + ' students assigned', { exact: true }).count()).toBe(1);
    const list = await (await page.request.get('/api/sections')).json();
    expect(list.map(section => section.id)).toEqual(expect.arrayContaining([id(103), id(711)]));
    for (const key of [id(103), id(703), id(203)]) {
      const detail = '/api/sections/' + key;
      const current = await dbSelect('sections', 'name,program_id,faculty_advisor_id',key);
      const request = await page.request.get(detail);
      if (key === id(103)) {
        expect(request.status()).toBe(200);
        expect(await request.json()).toMatchObject({ ...current, faculty_advisor: { id: process.env.WEB_FACULTY } });
      } else {
        expect(request.status()).toBe(404);
        expect(list.map(section => section.id)).not.toContain(key);
      }
      expect((await page.request.put(detail, { data: { name: 'Out of scope' } })).status()).toBe(403);
      expect(await dbSelect('sections','name,program_id,faculty_advisor_id',key)).toEqual(current);
    }
    await page.goto(home + 'attendance');
    await expect(page.getByText(sectionName, { exact: true })).toBeVisible();
    await expect(page.getByText(/Section .*Section B/)).toHaveCount(0);
    const marks = await rows(db.from('attendance_records')
      .select('session_id,status,attendance_sessions!inner(section_id)')
      .eq('attendance_sessions.section_id',id(103)).neq('status','NOT_MARKED'));
    const count = new Set(marks.map(row => row.session_id)).size;
    expect(marks.length).toBeGreaterThan(count);
    const present = marks.filter(r => ['PRESENT','APPROVED_ABSENCE','EXCUSED','LATE'].includes(r.status)).length;
    const absent = marks.filter(r => r.status === 'ABSENT').length;
    await expect(page.getByText(present + ' present', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(absent + ' absent', { exact: true }).first()).toBeVisible();
    expect.soft(await page.getByText(count + (count === 1 ? ' class' : ' classes'), { exact: true }).count()).toBe(1);
    expect.soft(await page.getByText(Math.floor(10000 * present / marks.length) / 100 + '%', { exact: true }).count()).toBeGreaterThan(0);
  } finally {
    await rows(db.from('attendance_records').delete().in('id',[extraMark,lateMark]));
  }
});
