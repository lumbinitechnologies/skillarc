import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { fixtureId, fixtureSql, fixtureVersion } from '../scripts/fixtures/academic.mjs';

import { accounts, extra } from './accounts.mjs';
export async function seed(directory, env, password) {
  const { API_URL, SERVICE_ROLE_KEY } = env;
  assert.equal(API_URL, 'http://127.0.0.1:58521');
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const ids = {};
  for (const { name, email } of accounts) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: { fixture_version: fixtureVersion },
    });
    if (error) throw error;
    ids[name] = data.user.id;
  }
  const anchor = new Date();
  const sql = fixtureSql(ids, anchor);
  // The standard fixture already provides one present mark. Add 37 present
  // and 13 absent marks on a separate campus to expose 74.51% rounding.
  const sessions = Array.from({ length: 50 }, (_, i) => ({
    id: fixtureId(500 + i),
    subject_id: fixtureId(304),
    section_id: fixtureId(303),
    faculty_id: ids['faculty-unconfigured'],
    attendance_date: new Date(anchor.getTime() - (i + 3) * 86400000).toISOString().slice(0, 10),
    period: 1,
  }));
  const records = sessions.map((session, i) => ({
    id: fixtureId(600 + i),
    session_id: session.id,
    student_id: ids['student-unconfigured'],
    status: i < 37 ? 'PRESENT' : 'ABSENT',
  }));
  for (let i = 0; i < 2; i++) {
    execFileSync(
      'docker',
      ['exec', '-i', 'supabase_db_' + directory, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'],
      { input: sql },
    );
    const periods = await admin.from('attendance_sessions').upsert(sessions);
    assert.equal(periods.error, null);
    const marks = await admin.from('attendance_records').upsert(records);
    assert.equal(marks.error, null);
    const flags = await admin
      .from('organizations')
      .update({ features: ['direct_onboarding', 'billing', 'placements', 'report_cards', 'admissions_workflow', 'intake_cohorts', 'video_call', 'interventions'] })
      .eq('id', fixtureId(1))
      .select('id')
      .single();
    assert.equal(flags.error, null);
    const sydney = await admin.from('organizations')
      .update({ features: ['multi_week_timetable', 'admissions_workflow', 'placements'] })
      .eq('id', fixtureId(2)).select('id').single();
    assert.equal(sydney.error, null);
    const companies = await admin.from('companies').upsert([
      { id: fixtureId(830), institution_id: fixtureId(100), name: 'India training partner' },
      { id: fixtureId(831), institution_id: fixtureId(200), name: 'Sydney training partner' },
      // Keep writes separate from the two read-only placement controls.
      { id: fixtureId(832), institution_id: fixtureId(100), name: 'Campus hiring lab' },
    ]);
    assert.equal(companies.error, null);
    const drives = await admin.from('job_posts').upsert(
      ['India', 'Sydney'].map((name, index) => ({
        id: fixtureId(840 + index),
        company_id: fixtureId(830 + index),
        institution_id: fixtureId(index === 0 ? 100 : 200),
        title: name + ' synthetic internship',
        deadline: '2099-05-01',
      })),
    );
    assert.equal(drives.error, null);
    const events = await admin.from('events').upsert(
      ['India', 'Sydney'].map((name, index) => ({
        id: fixtureId(820 + index),
        institution_id: fixtureId(index === 0 ? 100 : 200),
        title: name + ' synthetic open day',
        description: 'Workshop details for ' + name,
        venue: name + ' workshop hall',
        event_date: new Date(anchor.getTime() + 3 * 86400000).toISOString().slice(0, 19),
        created_by: index === 0 ? ids.admin : ids['admin-au'],
      })),
    );
    assert.equal(events.error, null);
    // Read-only statements. No checkout, provider or outbound payment calls.
    const plans = await admin.from('payment_plans').upsert([
      {
        id: fixtureId(810),
        institution_id: fixtureId(100),
        student_id: ids.student,
        total_amount: 975,
      },
      {
        id: fixtureId(811),
        institution_id: fixtureId(200),
        student_id: ids['student-au'],
        total_amount: 888,
      },
    ]);
    assert.equal(plans.error, null);
    const invoices = await admin.from('invoices').upsert([
      {
        id: fixtureId(812),
        payment_plan_id: fixtureId(810),
        amount_due: 325,
        due_date: '2025-02-01',
        status: 'PAID',
      },
      {
        id: fixtureId(813),
        payment_plan_id: fixtureId(810),
        amount_due: 650,
        due_date: '2099-03-01',
        status: 'UNPAID',
      },
      {
        id: fixtureId(814),
        payment_plan_id: fixtureId(811),
        amount_due: 888,
        due_date: '2099-03-01',
        status: 'UNPAID',
      },
    ]);
    assert.equal(invoices.error, null);
    // A reconciled historical invoice has evidence of the amount received.
    const settled=await admin.from('payments').upsert({
      id:fixtureId(815),invoice_id:fixtureId(812),amount_paid:325,paid_at:'2025-01-31T09:15:00',
      payment_method:'BANK_TRANSFER',reference_no:'SYN-SETTLED-325',
    });
    assert.equal(settled.error,null);
    const quiz = await admin
      .from('assignments')
      .update({
        questions: [
          { q: 'Which structure uses FIFO?', options: ['Queue', 'Stack'], answer: 0 },
          { q: 'What is two plus three?', options: ['Four', 'Five'], answer: 1 },
        ],
      })
      .eq('id', fixtureId(241))
      .select('id')
      .single();
    if (quiz.error) throw new Error('Local quiz fixture unavailable');
    const department = await admin.from('departments').upsert({
      id: fixtureId(701),
      institution_id: fixtureId(100),
      name: '[Synthetic] Languages',
    });
    assert.equal(department.error, null);
    const program = await admin.from('programs').upsert({
      id: fixtureId(702),
      institution_id: fixtureId(100),
      department_id: fixtureId(701),
      organization_id: fixtureId(1),
      name: '[Synthetic] English',
    });
    assert.equal(program.error, null);
    const section = await admin.from('sections').upsert({
      id: fixtureId(703),
      institution_id: fixtureId(100),
      program_id: fixtureId(702),
      semester: 1,
      name: '[Synthetic] Section B',
    });
    assert.equal(section.error, null);
    const profiles = extra.map(({ name, email, role }) => ({
      id: ids[name],
      name: '[Synthetic] ' + name,
      email,
      role,
      is_active: true,
      institution_id: ['ORG_ADMIN', 'SUPER_ADMIN'].includes(role) ? null : fixtureId(name === 'parent-au' ? 200 : 100),
      department_id: role.endsWith('_ADMIN') ? null : fixtureId(name === 'neighbor' ? 701 : name === 'parent-au' ? 201 : 101),
      organization_id: role === 'SUPER_ADMIN' ? null : fixtureId(name === 'parent-au' ? 2 : 1),
    }));
    const users = await admin.from('users').upsert(profiles);
    if (users.error) throw new Error('Profile seed: ' + users.error.message);
    const auLink = await admin.from('parent_student_relations').upsert({
      id: fixtureId(964), parent_id: ids['parent-au'], student_id: ids['student-au'], relationship: 'Guardian',
    });
    assert.equal(auLink.error, null);
    // Keep the baseline work week stable regardless of the runner's date.
    // Dedicated calendar tests place closures on specific teaching days.
    const weekend = new Date(anchor.getTime() + (6 - anchor.getUTCDay()) * 86400000).toISOString().slice(0, 10);
    const moved = await admin.from('academic_calendar_events').update({ start_date: weekend, end_date: weekend })
      .in('id', [fixtureId(130),fixtureId(230),fixtureId(330)]).select('id');
    assert.equal(moved.error, null);
    assert.equal(moved.data.length, 3);
    // A second program in the SAME department. Department membership alone
    // cannot distinguish these students. Languages is in another department.
    const otherProgram = {
      programs: {
        id: fixtureId(710), institution_id: fixtureId(100), department_id: fixtureId(101),
        organization_id: fixtureId(1), name: '[Synthetic] Design',
      },
      sections: {
        id: fixtureId(711), institution_id: fixtureId(100), program_id: fixtureId(710),
        semester: 1, name: '[Synthetic] Design studio',
      },
      subjects: {
        id: fixtureId(712), institution_id: fixtureId(100), program_id: fixtureId(710),
        semester: 1, name: '[Synthetic] Illustration', code: 'ART101', credits: 4, subject_type: 'THEORY',
      },
      students: {
        id: ids.designer, institution_id: fixtureId(100), program_id: fixtureId(710),
        section_id: fixtureId(711), semester: 1, registration_number: 'SYN-designer',
      },
    };
    for (const [table, row] of Object.entries(otherProgram)) {
      const result = await admin.from(table).upsert(row);
      assert.equal(result.error, null, table + ': ' + result.error?.message);
    }
    const grant = await admin.from('program_head_assignments').upsert({
      head_id: ids['program-head'], institution_id: fixtureId(100), program_id: fixtureId(102),
    });
    assert.equal(grant.error, null);
    const neighbor = await admin.from('students').upsert({
      id: ids.neighbor,
      institution_id: fixtureId(100),
      program_id: fixtureId(702),
      section_id: fixtureId(703),
      semester: 1,
      registration_number: 'SYN-neighbor',
    });
    assert.equal(neighbor.error, null);
    const staff = await admin.from('staff').upsert({
      id: ids.unassigned,
      institution_id: fixtureId(100),
      employee_id: 'SYN-unassigned',
    });
    if (staff.error) throw new Error('Staff fixture unavailable');
    // Same section and assignment as the unrelated student. Only the link
    // and the student's own grade should distinguish these records.
    for (const [index, name] of ['junior', 'senior'].entries()) {
      const student = ids[name];
      const school = {
        institution_id: fixtureId(100),
        program_id: fixtureId(102),
        section_id: fixtureId(103),
      };
      const enrolment = fixtureId(410 + index);
      const day = (offset) => new Date(anchor.getTime() + offset * 86400000).toISOString().slice(0, 10);
      const rows = {
        students: { id: student, ...school, semester: 1, registration_number: 'SYN-' + name },
        enrolments: {
          id: enrolment, student_id: student, ...school, status: 'ENROLLED',
          started_at: day(-30), ended_at: day(180),
        },
        enrolment_units: {
          id: fixtureId(412 + index), enrolment_id: enrolment, subject_id: fixtureId(104),
          trainer_id: ids.faculty, status: 'ACTIVE', planned_start: day(-30), planned_end: day(180),
        },
        submissions: {
          id: fixtureId(414 + index), assignment_id: fixtureId(140), student_id: student,
          status: 'graded', grade: index ? 92 : 71, feedback: 'Progress for ' + name,
        },
        parent_student_relations: {
          id: fixtureId(416 + index), parent_id: ids.pair, student_id: student, relationship: 'guardian',
        },
      };
      for (const [table, row] of Object.entries(rows)) {
        const result = await admin.from(table).upsert(row);
        assert.equal(result.error, null, table + ': ' + result.error?.message);
      }
    }
    const family = await admin.from('parent_student_relations').upsert(
      [ids.student, ids.empty].map((student, index) => ({
        id: fixtureId(401 + index),
        parent_id: ids.family,
        student_id: student,
        relationship: 'guardian',
      })),
    );
    assert.equal(family.error, null);
    const link = await admin.from('parent_student_relations').upsert({
      id: fixtureId(400),
      parent_id: ids.guardian,
      student_id: ids.student,
      relationship: 'guardian',
    });
    if (link.error) throw new Error('Guardian link: ' + link.error.message);
    for (const [table, column, key, count] of [
      ['users', 'id', ids.student, 1],
      ['parent_student_relations', 'parent_id', ids.pair, 2],
      ['parent_student_relations', 'parent_id', ids['parent-au'], 1],
      ['submissions', 'student_id', ids.junior, 1],
      ['submissions', 'student_id', ids.senior, 1],
      ['parent_student_relations', 'parent_id', ids.family, 2],
      ['parent_student_relations', 'parent_id', ids.guardian, 1],
      ['parent_student_relations', 'parent_id', ids.unlinked, 0],
      ['faculty_subjects', 'faculty_id', ids.unassigned, 0],
      ['faculty_subjects', 'faculty_id', ids.faculty, 1],
      ['enrolments', 'student_id', ids.withdrawn, 1],
    ]) {
      const result = await admin
        .from(table)
        .select('*', { count: 'exact', head: true })
        .eq(column, key);
      assert.equal(result.error, null);
      assert.equal(result.count, count, table + ' fixture cardinality');
    }
  }
  for (const bucket of ['student-documents', 'assignments', 'resumes', 'event-images']) {
    const options = { public: false };
    if (bucket === 'student-documents') options.fileSizeLimit = 20 * 1024 * 1024;
    const { error } = await admin.storage.createBucket(bucket, options);
    if (error && !/already exists/i.test(error.message)) throw error;
    const result = await admin.storage.getBucket(bucket);
    assert.equal(result.data?.public, false);
    if (bucket === 'student-documents') assert.equal(result.data?.file_size_limit, options.fileSizeLimit);
  }
  return ids;
}
