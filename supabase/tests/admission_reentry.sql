BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('95600000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name,features) VALUES(pg_temp.k(1),'Synthetic re-entry',ARRAY['admissions_workflow','billing']);
INSERT INTO institutions(id,organization_id,name,academic_time_zone)
 VALUES(pg_temp.k(11),pg_temp.k(1),'Synthetic campus','UTC');
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(31),'Synthetic department',pg_temp.k(11));
INSERT INTO users(id,role,organization_id,institution_id,is_active,email) VALUES
 (pg_temp.k(21),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(11),true,'officer@reentry.invalid'),
 (pg_temp.k(22),'STUDENT',pg_temp.k(1),pg_temp.k(11),true,'learner@reentry.invalid'),
 (pg_temp.k(24),'FACULTY',pg_temp.k(1),pg_temp.k(11),true,'trainer@reentry.invalid');
INSERT INTO programs(id,name,institution_id,department_id) VALUES
 (pg_temp.k(41),'Original qualification',pg_temp.k(11),pg_temp.k(31)),
 (pg_temp.k(42),'New qualification',pg_temp.k(11),pg_temp.k(31));
INSERT INTO sections(id,name,semester,institution_id,program_id) VALUES
 (pg_temp.k(51),'Original section',1,pg_temp.k(11),pg_temp.k(41)),(pg_temp.k(52),'New section',1,pg_temp.k(11),pg_temp.k(42));
INSERT INTO subjects(id,institution_id,program_id,name,code,semester) VALUES
 (pg_temp.k(71),pg_temp.k(11),pg_temp.k(41),'Original unit','RU-A',1),
 (pg_temp.k(73),pg_temp.k(11),pg_temp.k(42),'New unit','RU-B',1);
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id,semester) VALUES
 (pg_temp.k(24),pg_temp.k(11),pg_temp.k(51),pg_temp.k(71),1),
 (pg_temp.k(24),pg_temp.k(11),pg_temp.k(52),pg_temp.k(73),1);
INSERT INTO timetable_slots(id,institution_id,section_id,subject_id,faculty_id,day,period,semester) VALUES
 (pg_temp.k(72),pg_temp.k(11),pg_temp.k(51),pg_temp.k(71),pg_temp.k(24),'Monday',1,1),
 (pg_temp.k(74),pg_temp.k(11),pg_temp.k(52),pg_temp.k(73),pg_temp.k(24),'Tuesday',1,1);
INSERT INTO intakes(id,institution_id,name,start_date,end_date,capacity)
 VALUES(pg_temp.k(91),pg_temp.k(11),'Synthetic intake',current_date-10,current_date+90,2);
INSERT INTO admission_fee_configurations(id,institution_id,program_id,intake_id,amount,currency)
 VALUES(pg_temp.k(92),pg_temp.k(11),pg_temp.k(41),pg_temp.k(91),1500,'AUD'),
       (pg_temp.k(93),pg_temp.k(11),pg_temp.k(42),pg_temp.k(91),1500,'AUD');
INSERT INTO admissions_applications(id,institution_id,program_id,intake_id,fee_configuration_id,email,first_name,last_name,status,course_start_date,course_end_date)
 SELECT pg_temp.k(n),pg_temp.k(11),pg_temp.k(CASE WHEN n=101 THEN 41 ELSE 42 END),pg_temp.k(91),
 pg_temp.k(CASE WHEN n=101 THEN 92 ELSE 93 END),'learner@reentry.invalid',
 'Synthetic','Learner','OFFER_ACCEPTED',current_date-1,current_date+60 FROM generate_series(101,103) n;
INSERT INTO admission_documents_v2(id,application_id,institution_id,document_type,version,rendered_html,status,created_by)
 SELECT pg_temp.k(n+20),pg_temp.k(n),pg_temp.k(11),'AGREEMENT',1,'<p>Synthetic agreement</p>','SIGNED',pg_temp.k(21)
 FROM generate_series(101,103) n;
INSERT INTO offer_letters(application_id,term_start,term_end,status,course_fees,currency,agreement_document_id,signed_at,acceptance_reference)
 SELECT pg_temp.k(n),current_date-1,current_date+60,'ACCEPTED',1500,'AUD',pg_temp.k(n+20),now(),'SYN-REENTRY-'||n
 FROM generate_series(101,103) n;
CREATE FUNCTION pg_temp.convert(n int, end_offset int DEFAULT 0) RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.admissions_convert_to_enrolment(pg_temp.k(n),pg_temp.k(21),jsonb_build_object(
 'program_id',pg_temp.k(CASE WHEN n=101 THEN 41 ELSE 42 END),'intake_id',pg_temp.k(91),
 'section_id',pg_temp.k(CASE WHEN n=101 THEN 51 ELSE 52 END),'trainer_id',pg_temp.k(24),
 'semester',1,'course_start',current_date-1,'course_end',current_date+60+end_offset,
 'units',jsonb_build_array(jsonb_build_object('subject_id',pg_temp.k(CASE WHEN n=101 THEN 71 ELSE 73 END),'planned_start',current_date-1,'planned_end',current_date+60)),
 'timetable',jsonb_build_array(jsonb_build_object('subject_id',pg_temp.k(CASE WHEN n=101 THEN 71 ELSE 73 END),'slot_id',pg_temp.k(CASE WHEN n=101 THEN 72 ELSE 74 END)))))
$$;
UPDATE users SET is_active=false WHERE id=pg_temp.k(22);
SELECT throws_ok('SELECT pg_temp.convert(101)','23514',NULL,'inactive linked student is denied');
UPDATE users SET is_active=true WHERE id=pg_temp.k(22);
SELECT throws_ok($$UPDATE admissions_applications SET student_id=pg_temp.k(24) WHERE id=pg_temp.k(101)$$,
 '23514',NULL,'linked identity must match accepted application email');
SELECT is(pg_temp.convert(101)->>'idempotent','false','first accepted offer converts');
SELECT is(pg_temp.convert(101)->>'idempotent','true','same application retry is idempotent');
SELECT throws_ok('SELECT pg_temp.convert(102)','23514',NULL,'second active qualification held');
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(91)),1,'held offer allocates no seat');
SELECT is((SELECT count(*)::int FROM invoices WHERE source_application_id=pg_temp.k(102)),0,'held offer creates no invoice');
SELECT is((SELECT status FROM admissions_applications WHERE id=pg_temp.k(102)),'OFFER_ACCEPTED','held offer remains accepted');
SELECT is((SELECT status FROM enrolment_units WHERE enrolment_id=(SELECT id FROM enrolments WHERE source_application_id=pg_temp.k(101))),'ACTIVE','confirmed formal unit is active');
SELECT is(public.change_student_placement(pg_temp.k(21),pg_temp.k(22),'WITHDRAW',pg_temp.k(110),0,
 pg_temp.k(51),(SELECT id FROM enrolments WHERE source_application_id=pg_temp.k(101)),NULL,true,'Synthetic withdrawal')->>'revision','1','withdraw using the audited transition');
UPDATE intakes SET admissions_open=false WHERE id=pg_temp.k(91);
UPDATE admission_fee_configurations SET is_active=false WHERE id IN (pg_temp.k(92),pg_temp.k(93));
SELECT throws_ok('SELECT pg_temp.convert(102,1)','23514',NULL,'changing an accepted term rolls back re-entry');
SELECT ok((SELECT withdrawn_on IS NOT NULL AND section_id IS NULL AND placement_revision=1 FROM students WHERE id=pg_temp.k(22)),'failed re-entry preserves withdrawn placement');
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(91)),0,'failed re-entry consumes no capacity');
SELECT is((SELECT count(*)::int FROM invoices WHERE source_application_id=pg_temp.k(102)),0,'failed re-entry creates no invoices');
SELECT is((SELECT count(*)::int FROM student_placement_events WHERE action='REENTRY'),0,'failed re-entry creates no event');
SELECT is(pg_temp.convert(102)->>'idempotent','false','accepted offer converts after admissions closure and fee version retirement');
SELECT is(pg_temp.convert(102)->>'idempotent','true','re-entry retry is idempotent');
SELECT ok((SELECT withdrawn_on IS NULL AND section_id=pg_temp.k(52) AND placement_revision=2 FROM students WHERE id=pg_temp.k(22)),'re-entry restores one placement');
SELECT is((SELECT count(*)::int FROM student_placement_events WHERE action='REENTRY' AND actor_id=pg_temp.k(21)
 AND reason IS NOT NULL AND effective_on=(created_at AT TIME ZONE 'UTC')::date
 AND previous_state->>'status'='WITHDRAWN' AND resulting_state->>'status'='ENROLLED'),1,'audited re-entry records actor date reason and states');
SELECT is((SELECT count(*)::int FROM enrolments WHERE student_id=pg_temp.k(22)),2,'old and new enrolments retained');
SELECT is((SELECT count(*)::int FROM invoices WHERE source_application_id=pg_temp.k(101)),3,'original invoices retained');
SELECT is((SELECT count(*)::int FROM invoices WHERE source_application_id=pg_temp.k(102)),3,'only one new set of invoices');
SELECT is((SELECT currency FROM payment_plans WHERE source_application_id=pg_temp.k(102)),'AUD','new plan preserves the exact accepted currency');
SELECT ok(skillarc_private.course_member(pg_temp.k(22),pg_temp.k(73),ARRAY[pg_temp.k(52)]),
 'current formal unit restores course access after re-entry');
SELECT is((SELECT status FROM enrolment_units WHERE enrolment_id=(SELECT id FROM enrolments WHERE source_application_id=pg_temp.k(101))),'WITHDRAWN','former formal unit remains withdrawn');
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(91)),1,'one seat after re-entry');
SELECT throws_ok('SELECT pg_temp.convert(103)','23514',NULL,'another active offer held after re-entry');
SELECT is((SELECT count(*)::int FROM invoices WHERE source_application_id=pg_temp.k(103)),0,'third offer creates no invoices');
SELECT ok(NOT has_function_privilege('service_role','skillarc_private.admissions_convert_unchecked(uuid,uuid,jsonb)','execute'),'unchecked implementation cannot bypass wrapper');
SELECT is((SELECT program_id FROM students WHERE id=pg_temp.k(22)),pg_temp.k(42),'current placement moved to the new qualification');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(21)::text,true);
CREATE FUNCTION pg_temp.plan_program(application integer) RETURNS text LANGUAGE sql AS $$
 SELECT record->>'program' FROM jsonb_array_elements(public.billing_statement(pg_temp.k(11),pg_temp.k(22))) record
 JOIN public.payment_plans p ON p.id=(record->>'id')::uuid
 WHERE p.source_application_id=pg_temp.k(application)
$$;
SELECT is(pg_temp.plan_program(101),'Original qualification','original invoice retains qualification after re-entry');
SELECT is(pg_temp.plan_program(102),'New qualification','new invoice identifies its own qualification');
SELECT * FROM finish();
ROLLBACK;
