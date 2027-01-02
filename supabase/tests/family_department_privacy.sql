BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();

CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('96570000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', pg_temp.k(n)::text, true);
END
$$;

INSERT INTO organizations (id, name) VALUES (pg_temp.k(1), 'Synthetic family scope');
INSERT INTO institutions (id, organization_id, name) VALUES
  (pg_temp.k(2), pg_temp.k(1), 'First campus'),
  (pg_temp.k(3), pg_temp.k(1), 'Second campus');
INSERT INTO departments (id, institution_id, name) VALUES
  (pg_temp.k(4), pg_temp.k(2), 'Original department'),
  (pg_temp.k(5), pg_temp.k(2), 'Destination department');
INSERT INTO programs (id, institution_id, department_id, name) VALUES
  (pg_temp.k(6), pg_temp.k(2), pg_temp.k(4), 'Moving program'),
  (pg_temp.k(7), pg_temp.k(2), pg_temp.k(5), 'Other program');
INSERT INTO sections (id, institution_id, program_id, semester, name) VALUES
  (pg_temp.k(8), pg_temp.k(2), pg_temp.k(6), 1, 'Class A');
INSERT INTO subjects (id, institution_id, program_id, semester, name, code) VALUES
  (pg_temp.k(9), pg_temp.k(2), pg_temp.k(6), 1, 'Unit A', 'FAM01');

INSERT INTO users (id, organization_id, institution_id, department_id, role, name, email, is_active)
SELECT pg_temp.k(id), pg_temp.k(1), CASE WHEN campus IS NOT NULL THEN pg_temp.k(campus) END,
  CASE WHEN dept IS NOT NULL THEN pg_temp.k(dept) END, role, name, 'family' || id || '@scope.invalid', active
FROM (VALUES
  (10, 2, 4, 'HOD', 'Original head', true),
  (11, 2, 5, 'HOD', 'Destination head', true),
  (12, 2, 4, 'STUDENT', 'Moving learner', true),
  (13, 2, 5, 'STUDENT', 'Other learner', true),
  (14, 3, NULL, 'STUDENT', 'Foreign learner', true),
  (15, 2, NULL, 'PARENT', 'Family parent', true),
  (16, 3, NULL, 'PARENT', 'Foreign parent', true),
  (17, 2, NULL, 'INSTITUTION_ADMIN', 'Campus administrator', true),
  (18, 2, 4, 'PROGRAM_HEAD', 'Program head', true),
  (19, 2, 4, 'FACULTY', 'Assigned faculty', true),
  (20, 2, 4, 'FACULTY', 'Unassigned faculty', true),
  (21, 2, NULL, 'PARENT', 'Suspended parent', false),
  (22, 2, NULL, 'PARENT', 'Unlinked parent', true),
  (23, NULL, NULL, 'ORG_ADMIN', 'Organization administrator', true),
  (24, 3, NULL, 'INSTITUTION_ADMIN', 'Other campus administrator', true)
) AS member(id, campus, dept, role, name, active);
INSERT INTO students (id, institution_id, program_id, section_id) VALUES
  (pg_temp.k(12), pg_temp.k(2), pg_temp.k(6), pg_temp.k(8)),
  (pg_temp.k(13), pg_temp.k(2), pg_temp.k(7), NULL),
  (pg_temp.k(14), pg_temp.k(3), NULL, NULL);
INSERT INTO program_head_assignments (head_id, program_id, institution_id)
  VALUES (pg_temp.k(18), pg_temp.k(6), pg_temp.k(2));
INSERT INTO faculty_subjects (faculty_id, subject_id, section_id, institution_id)
  VALUES (pg_temp.k(19), pg_temp.k(9), pg_temp.k(8), pg_temp.k(2));

INSERT INTO parent_student_relations (id, parent_id, student_id, relationship) VALUES
  (pg_temp.k(30), pg_temp.k(15), pg_temp.k(12), 'Guardian'),
  (pg_temp.k(31), pg_temp.k(15), pg_temp.k(13), 'Guardian'),
  (pg_temp.k(32), pg_temp.k(15), pg_temp.k(14), 'Invalid campus'),
  (pg_temp.k(33), pg_temp.k(16), pg_temp.k(12), 'Invalid campus'),
  (pg_temp.k(34), pg_temp.k(16), pg_temp.k(14), 'Guardian'),
  (pg_temp.k(35), pg_temp.k(21), pg_temp.k(12), 'Guardian');
INSERT INTO complaints (id, student_id, title) VALUES
  (pg_temp.k(40), pg_temp.k(12), 'Moving complaint'),
  (pg_temp.k(41), pg_temp.k(13), 'Other complaint');
INSERT INTO permissions (id, name) VALUES (pg_temp.k(42), 'synthetic_family_scope');
INSERT INTO user_permissions (id, user_id, permission_id)
  SELECT pg_temp.k(n + 50), pg_temp.k(n), pg_temp.k(42)
  FROM unnest(ARRAY[10, 12, 13, 19, 20]) AS target(n);
-- A stale learner profile cache cannot determine complaint or permission visibility.
UPDATE users SET department_id = pg_temp.k(5) WHERE id = pg_temp.k(12);

SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations), ARRAY[pg_temp.k(30)],
  'original HOD sees only valid current-department relationship metadata');
SELECT is((SELECT array_agg(id) FROM complaints), ARRAY[pg_temp.k(40)],
  'original HOD sees only current-department complaints');
SELECT is((SELECT array_agg(user_id ORDER BY user_id) FROM user_permissions WHERE permission_id = pg_temp.k(42)),
  ARRAY[pg_temp.k(10), pg_temp.k(12), pg_temp.k(19), pg_temp.k(20)],
  'original HOD permission records follow authoritative student placement and assigned staff departments');
SELECT pg_temp.actor(11);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations), ARRAY[pg_temp.k(31)],
  'other HOD cannot read the sibling relationship outside their own department');
SELECT is((SELECT array_agg(id) FROM complaints), ARRAY[pg_temp.k(41)],
  'learner profile cache cannot grant the other HOD a complaint');
SELECT is((SELECT array_agg(user_id) FROM user_permissions WHERE permission_id = pg_temp.k(42)), ARRAY[pg_temp.k(13)],
  'learner profile cache and campus membership cannot grant unrelated permission records');
SELECT pg_temp.actor(18);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations), ARRAY[pg_temp.k(30)],
  'explicit program oversight preserves its legitimate link');
SELECT pg_temp.actor(19);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations), ARRAY[pg_temp.k(30)],
  'assigned faculty can see their current learner relationship');
SELECT is((SELECT array_agg(user_id) FROM user_permissions WHERE permission_id = pg_temp.k(42)), ARRAY[pg_temp.k(19)],
  'faculty can read their own permission assignment');
SELECT pg_temp.actor(20);
SELECT is((SELECT count(*) FROM parent_student_relations), 0::bigint,
  'unassigned faculty cannot read campus relationship metadata');
SELECT pg_temp.actor(15);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations), ARRAY[pg_temp.k(30), pg_temp.k(31)],
  'parent sees both current valid children and no stale foreign relationship');
SELECT is(public.user_is_linked_student(pg_temp.k(14)), false, 'stale foreign relationship grants no family access');
SELECT pg_temp.actor(12);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations), ARRAY[pg_temp.k(30)],
  'learner sees their legitimate active parent link');
SELECT is((SELECT array_agg(id) FROM complaints), ARRAY[pg_temp.k(40)],
  'learner still sees their own complaint');
SELECT pg_temp.actor(21);
SELECT is((SELECT count(*) FROM parent_student_relations), 0::bigint, 'suspended parent has no family access');
SELECT pg_temp.actor(17);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations),
  ARRAY[pg_temp.k(30), pg_temp.k(31), pg_temp.k(35)],
  'campus admin can review valid active and suspended parent links');
SELECT is((SELECT count(*) FROM users WHERE id = pg_temp.k(22)), 1::bigint,
  'campus admin retains the valid unlinked parent management row');
WITH removed AS (DELETE FROM parent_student_relations WHERE id = pg_temp.k(35) RETURNING id)
SELECT is((SELECT count(*) FROM removed), 1::bigint, 'campus admin may remove a suspended parent link');
SELECT throws_ok($$INSERT INTO parent_student_relations (parent_id, student_id) VALUES (pg_temp.k(21), pg_temp.k(12))$$,
  '42501', NULL, 'campus admin cannot create a relationship for a suspended parent');
SELECT throws_ok($$INSERT INTO parent_student_relations (parent_id, student_id) VALUES (pg_temp.k(15), pg_temp.k(14))$$,
  '42501', NULL, 'campus admin cannot create a relationship to the other campus');
SELECT pg_temp.actor(24);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations), ARRAY[pg_temp.k(34)],
  'other campus admin sees only its own valid relationship');
SELECT pg_temp.actor(23);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations),
  ARRAY[pg_temp.k(30), pg_temp.k(31), pg_temp.k(34)],
  'organization administration can see both valid campuses but no stale cross-campus relationships');

RESET ROLE;
UPDATE programs SET department_id = pg_temp.k(5) WHERE id = pg_temp.k(6);
UPDATE users SET department_id = pg_temp.k(4) WHERE id = pg_temp.k(12);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is((SELECT count(*) FROM parent_student_relations), 0::bigint, 'former HOD loses relationship ids and kind after department move');
SELECT is((SELECT count(*) FROM complaints), 0::bigint, 'former HOD loses learner complaints after department move');
SELECT is((SELECT count(*) FROM user_permissions WHERE user_id = pg_temp.k(12)), 0::bigint,
  'former HOD loses learner permission records after department move');
SELECT pg_temp.actor(11);
SELECT is((SELECT array_agg(id ORDER BY id) FROM parent_student_relations), ARRAY[pg_temp.k(30), pg_temp.k(31)],
  'destination HOD receives the current valid relationships');
SELECT is((SELECT array_agg(id ORDER BY id) FROM complaints), ARRAY[pg_temp.k(40), pg_temp.k(41)],
  'destination HOD receives the moved learner complaint');
SELECT is((SELECT array_agg(user_id ORDER BY user_id) FROM user_permissions WHERE permission_id = pg_temp.k(42)),
  ARRAY[pg_temp.k(12), pg_temp.k(13)], 'destination HOD receives learner permissions despite stale user cache');

RESET ROLE;
UPDATE users SET is_active=false WHERE id=pg_temp.k(12);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(15);
SELECT ok(NOT public.user_is_linked_student(pg_temp.k(12)),'dormant learner link grants the parent no access');
SELECT pg_temp.actor(17);
SELECT is((SELECT count(*) FROM parent_student_relations WHERE id=pg_temp.k(30)),1::bigint,
  'current campus administrator can review a dormant learner link');
WITH removed AS (DELETE FROM parent_student_relations WHERE id=pg_temp.k(30) RETURNING id)
SELECT is((SELECT count(*) FROM removed),1::bigint,'current campus administrator can remove a dormant learner link');
SELECT throws_ok($$INSERT INTO parent_student_relations(parent_id,student_id) VALUES(pg_temp.k(15),pg_temp.k(12))$$,
  '42501',NULL,'active guardian cannot be linked to a dormant learner');
RESET ROLE;
UPDATE users SET is_active=true WHERE id=pg_temp.k(12);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(15);
SELECT ok(NOT public.user_is_linked_student(pg_temp.k(12)),'reactivation cannot restore the removed relationship');

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
