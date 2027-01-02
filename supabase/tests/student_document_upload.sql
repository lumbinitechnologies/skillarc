BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();

CREATE FUNCTION pg_temp.k(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95970000-0000-4000-8001-' || lpad(n::text, 12, '0'))::uuid
$$;

INSERT INTO organizations (id, name) VALUES
  (pg_temp.k(1), 'Student evidence organization'), (pg_temp.k(2), 'Other evidence organization');
INSERT INTO institutions (id, name, organization_id) VALUES
  (pg_temp.k(3), 'Document campus', pg_temp.k(1)),
  (pg_temp.k(4), 'Sibling document campus', pg_temp.k(1)),
  (pg_temp.k(5), 'Foreign document campus', pg_temp.k(2));
INSERT INTO users (id, role, organization_id, institution_id, is_active) VALUES
  (pg_temp.k(10), 'ORG_ADMIN', pg_temp.k(1), NULL, true),
  (pg_temp.k(11), 'INSTITUTION_ADMIN', pg_temp.k(1), pg_temp.k(3), true),
  (pg_temp.k(12), 'INSTITUTION_ADMIN', pg_temp.k(1), pg_temp.k(4), false),
  (pg_temp.k(13), 'STUDENT', pg_temp.k(1), pg_temp.k(4), true),
  (pg_temp.k(14), 'STUDENT', pg_temp.k(2), pg_temp.k(5), true);
INSERT INTO students (id, institution_id) VALUES
  (pg_temp.k(13), pg_temp.k(4)), (pg_temp.k(14), pg_temp.k(5));

CREATE FUNCTION pg_temp.upload(doc integer, actor integer, student integer DEFAULT 13, campus integer DEFAULT 4)
RETURNS SETOF public.student_documents LANGUAGE sql AS $$
  SELECT * FROM public.record_student_document_upload(
    pg_temp.k(doc), pg_temp.k(student), pg_temp.k(campus), pg_temp.k(actor), NULL, NULL,
    'OTHER_SUPPORTING_EVIDENCE', 'Synthetic evidence',
    pg_temp.k(campus)::text || '/' || pg_temp.k(student)::text || '/other_supporting_evidence/' || pg_temp.k(doc)::text || '-evidence.pdf',
    'evidence.pdf', 'application/pdf', 32, repeat('a', 64)
  )
$$;

SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT * FROM pg_temp.upload(20, 10)', '42501', NULL, 'signed-in clients cannot use the version write RPC');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT throws_ok('SELECT * FROM pg_temp.upload(20, 10, 14, 5)', '42501', NULL, 'organization admin denied in a foreign organization');
SELECT throws_ok('SELECT * FROM pg_temp.upload(20, 10, 14, 4)', '42501', NULL, 'supplied campus must be the current student campus');
SELECT throws_ok('SELECT * FROM pg_temp.upload(20, 11)', '42501', NULL, 'institution admin denied in a sibling campus');
SELECT throws_ok('SELECT * FROM pg_temp.upload(20, 12)', '42501', NULL, 'inactive institution admin denied');
SELECT throws_ok('SELECT * FROM pg_temp.upload(20, 13)', '42501', NULL, 'students cannot write version records');
SELECT is((SELECT version FROM pg_temp.upload(20, 10)), 1, 'organization admin can upload in a campus it owns');
RESET ROLE;

CREATE FUNCTION pg_temp.fail_archive() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'synthetic archive failure';
END;
$$;
CREATE TRIGGER test_student_document_archive_failure
  BEFORE UPDATE ON public.student_documents FOR EACH ROW
  WHEN (old.id = pg_temp.k(20)) EXECUTE FUNCTION pg_temp.fail_archive();

SET LOCAL ROLE service_role;
SELECT throws_ok('SELECT * FROM pg_temp.upload(21, 10)', 'P0001', 'synthetic archive failure', 'archive failure aborts replacement');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM student_documents WHERE id = pg_temp.k(21)), 0, 'failed replacement leaves no new row');
SELECT is((SELECT status FROM student_documents WHERE id = pg_temp.k(20)), 'PENDING', 'original remains pending after rollback');
DROP TRIGGER test_student_document_archive_failure ON public.student_documents;

SET LOCAL ROLE service_role;
SELECT is((SELECT version FROM pg_temp.upload(21, 10)), 2, 'replacement receives the next version');
SELECT is((SELECT version FROM pg_temp.upload(21, 10)), 2, 'retry uses the same committed version');
RESET ROLE;
SELECT is((SELECT status FROM student_documents WHERE id = pg_temp.k(20)), 'ARCHIVED', 'original archived');
SELECT is((SELECT superseded_by FROM student_documents WHERE id = pg_temp.k(20)), pg_temp.k(21), 'original points to replacement');
SELECT is((SELECT count(*)::int FROM student_documents WHERE student_id = pg_temp.k(13)), 2, 'retry retains only the two versions');
SELECT is((SELECT count(*)::int FROM audit_logs
  WHERE entity_id = pg_temp.k(13) AND action = 'STUDENT_DOCUMENT_UPLOADED'), 2, 'one upload audit event per version');
SELECT * FROM finish();
ROLLBACK;
