import { test, expect } from './roles.mjs';
import { fixtures, rows } from './local.mjs';
import { fixtureId } from '../scripts/fixtures/academic.mjs';

const id = fixtureId;
const date = (start, days = 0) => new Date(Date.parse(start + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const secondWeek = async () => rows(fixtures().from('timetable_weeks').select('start_date,end_date').eq('id',id(211)).single());

// The two instants bracket Sydney midnight even across DST. The browser
// stays in Kolkata and both UTC and its own clock are still on Sunday.
function midnight(day) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23' });
  for (const offset of [10,11]) {
    const point = Date.parse(day + 'T00:00:00Z') - offset * 3600000;
    if (formatter.format(point) === '00:00') return point;
  }
  throw new Error('Sydney day boundary unavailable');
}

async function withClosures(run) {
  const db = fixtures();
  const week = await secondWeek();
  const campus = id(200);
  const save = (number, title, days, closed) => ({
    id: id(number), institution_id: campus, title, event_type: 'PUBLIC_HOLIDAY',
    start_date: date(week.start_date, days), end_date: date(week.start_date, days), affects_classes: closed,
  });
  const records = [save(965, 'Sydney teaching break', 0, true), save(966, 'Open library day', 1, false)];
  await rows(db.from('academic_calendar_events').insert(records));
  // Faculty may see a week only through a session assigned to them.
  // Do not widen access to other staff's schedules just to populate the picker.
  try {
    const slot = await rows(db.from('timetable_slots').select('*').eq('id', id(225)).single());
    await rows(db.from('timetable_slots').insert({ ...slot, id: id(967), week_id: id(210),
      room: 'Sydney preparation' }));
    try { await run(week); }
    finally { await rows(db.from('timetable_slots').delete().eq('id', id(967))); }
  } finally {
    await rows(db.from('academic_calendar_events').delete().in('id', records.map(r => r.id)));
  }
}

for (const [scenario, user, role] of [
  ['student-multiweek-timetable-and-closures-in-browser','student-au','student'],
  ['faculty-multiweek-closures','faculty-au','faculty'],
  ['parent-multiweek-closures','parent-au','parent'],
]) {
  test(scenario + ' keep campus dates, closures, adjacent teaching days and published weeks separate', async ({
    page, login,
  }) => {
    await login(user);
    await withClosures(async week => {
      const point = midnight(week.start_date);
      await page.clock.setFixedTime(point - 60000);
      await page.goto('/dashboard/' + role + '/timetable');
      const first = page.getByRole('button', { name: /Week 1/ });
      const second = page.getByRole('button', { name: /Week 2/ });
      const room = page.getByText('Synthetic room 202', { exact: true });
      const site = page.getByRole('heading', { name: 'Sydney teaching break' });
      if (role === 'parent') await page.getByRole('button', { name: /^week$/i }).click();
      await expect(first).toBeVisible();
      await expect(first).toHaveAttribute('aria-pressed','true');
      await expect(site).toHaveCount(0);
      if (role === 'parent') await expect(page.getByText('SYN101',{exact:true})).toHaveCount(1);
      else await expect(page.getByText('Sydney preparation',{exact:true})).toHaveCount(1);
      await expect(page.getByText('Synthetic room 101', { exact: true })).toHaveCount(0);

      await page.clock.setFixedTime(point + 60000);
      await page.reload();
      await expect(second).toBeVisible();
      await expect(second).toHaveAttribute('aria-pressed','true');
      await second.click();
      await expect(site).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Open library day' })).toBeVisible();
      if (role === 'parent') {
        await page.getByRole('button', { name: /^week$/i }).click();
        await expect(page.getByText('SYN101', { exact: true })).toHaveCount(4);
        await page.getByRole('button', { name: /^day$/i }).click();
        await page.getByRole('button', { name: /^mon/i }).click();
        await expect(page.getByText('SYN101', { exact: true })).toHaveCount(0);
        await page.getByRole('button', { name: /^tue/i }).click();
        await expect(page.getByText('SYN101', { exact: true })).toHaveCount(1);
      } else {
        await expect(room.first()).toBeVisible();
        await expect(room).toHaveCount(4);
        await expect(page.getByText('Synthetic room 101', { exact: true })).toHaveCount(0);
      }
      await first.click();
      await expect(site).toHaveCount(0);
      await expect(page.getByText('Open library day')).toHaveCount(0);
      await expect(room).toHaveCount(0);
      await second.click();
      await expect(site).toBeVisible();
    });
  });
}

test('student-static-closure-and-export static list and print use only open sessions', async ({ page, login }) => {
  const db = fixtures();
  const start = '2027-03-01';
  const entry = { id:id(968), institution_id:id(100), title:'Synthetic Monday and Tuesday closure',
    event_type:'TERM_BREAK', start_date:start, end_date:date(start,1), affects_classes:true };
  await rows(db.from('academic_calendar_events').insert(entry));
  try {
    await login('student');
    await page.clock.setFixedTime(new Date('2027-03-03T00:10:00Z'));
    await page.goto('/dashboard/student/timetable');
    await expect(page.getByRole('heading',{ name:entry.title })).toBeVisible();
    await expect(page.getByText('Synthetic room 101',{ exact:true })).toHaveCount(3);
    await page.getByRole('button',{ name:'List',exact:true }).click();
    await expect(page.getByText('Synthetic room 101',{ exact:true })).toHaveCount(3);
    await page.getByRole('button',{ name:'Export & Print' }).click();
    await expect(page.getByText(/📍 Synthetic room 101/)).toHaveCount(3);
    const csv = await exported(page, 'Export CSV');
    expect(csv.split(/\r?\n/).filter(line => line.includes('SYN101'))).toHaveLength(3);
    expect(csv).not.toMatch(/Monday|Tuesday|room 202/);
    const ics = await exported(page, 'Export .ICS');
    expect(ics).toContain('DTSTART:20270303T033000Z');
    expect(ics).toContain('DTEND:20270303T043000Z');
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(ics).not.toContain('20270301T');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name:'Timetable export' })).toHaveCount(0);
    await expect(page.getByRole('button',{ name:'Export & Print' })).toBeFocused();
  } finally {
    await rows(db.from('academic_calendar_events').delete().eq('id',entry.id));
  }
});

async function exported(page, name) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name, exact:true }).click(),
  ]);
  const stream = await download.createReadStream();
  const content = [];
  for await (const chunk of stream) content.push(chunk);
  return Buffer.concat(content).toString('utf8');
}

test('student-calendar-export selected Sydney week yields exact campus instants, with no closed period', async ({
  page, login,
}) => {
  await login('student-au');
  await withClosures(async week => {
    await page.clock.setFixedTime(midnight(week.start_date) - 60000);
    await page.goto('/dashboard/student/timetable');
    await page.getByRole('button', { name:/Week 2/ }).click();
    await page.getByRole('button',{ name:'Export & Print' }).click();
    const ics = await exported(page, 'Export .ICS');
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(4);
    const stamp = time => new Date(time).toISOString().slice(0,19).replace(/[-:]/g,'') + 'Z';
    const tuesday = midnight(date(week.start_date,1));
    expect(ics).toContain('DTSTART:' + stamp(tuesday + 615 * 60000));
    expect(ics).toContain('DTEND:' + stamp(tuesday + 675 * 60000));
    expect(ics).not.toContain('DTSTART:' + stamp(midnight(week.start_date) + 615 * 60000));
  });
});
