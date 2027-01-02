BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('95700000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name,features) VALUES(pg_temp.k(1),'Synthetic re-entry',ARRAY['admissions_workflow']);
INSERT INTO institutions(id,organization_id,name,academic_time_zone)
 VALUES(pg_temp.k(11),pg_temp.k(1),'Synthetic campus','UTC');
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(31),'Synthetic department',pg_temp.k(11));
INSERT INTO users(id,role,organization_id,institution_id,is_active,email) VALUES
 (pg_temp.k(21),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(11),true,'officer@reentry.invalid'),
 (pg_temp.k(22),'STUDENT',pg_temp.k(1),pg_temp.k(11),true,'learner@reentry.invalid'),
 (pg_temp.k(24),'FACULTY',pg_temp.k(1),pg_temp.k(11),true,'trainer@reentry.invalid');
INSERT INTO programs(id,name,institution_id,department_id) VALUES(pg_temp.k(41),'Synthetic program',pg_temp.k(11),pg_temp.k(31));
INSERT INTO sections(id,name,semester,institution_id,program_id) VALUES(pg_temp.k(51),'Synthetic section',1,pg_temp.k(11),pg_temp.k(41));
INSERT INTO subjects(id,institution_id,program_id,name,code,semester) VALUES(pg_temp.k(71),pg_temp.k(11),pg_temp.k(41),'Synthetic unit','RU',1);
INSERT INTO timetable_slots(id,institution_id,section_id,subject_id,faculty_id,day,period,semester)
 VALUES(pg_temp.k(72),pg_temp.k(11),pg_temp.k(51),pg_temp.k(71),pg_temp.k(24),'Monday',1,1);
INSERT INTO intakes(id,institution_id,name,start_date,end_date,capacity)
 VALUES(pg_temp.k(91),pg_temp.k(11),'Synthetic intake',current_date-10,current_date+90,2);
INSERT INTO admission_fee_configurations(id,institution_id,program_id,intake_id,amount,currency)
 VALUES(pg_temp.k(92),pg_temp.k(11),pg_temp.k(41),pg_temp.k(91),1500,'AUD');
INSERT INTO admissions_applications(id,institution_id,program_id,intake_id,fee_configuration_id,email,first_name,last_name,status,course_start_date,course_end_date)
 SELECT pg_temp.k(n),pg_temp.k(11),pg_temp.k(41),pg_temp.k(91),pg_temp.k(92),'learner@reentry.invalid',
 'Synthetic','Learner','OFFER_ACCEPTED',current_date-1,current_date+60 FROM generate_series(101,103) n;
INSERT INTO admission_documents_v2(id,application_id,institution_id,document_type,version,rendered_html,status,created_by)
 SELECT pg_temp.k(n+20),pg_temp.k(n),pg_temp.k(11),'AGREEMENT',1,'<p>Synthetic agreement</p>','SIGNED',pg_temp.k(21)
 FROM generate_series(101,103) n;
INSERT INTO offer_letters(application_id,term_start,term_end,status,course_fees,currency,agreement_document_id,signed_at,acceptance_reference)
 SELECT pg_temp.k(n),current_date-1,current_date+60,'ACCEPTED',1500,'AUD',pg_temp.k(n+20),now(),'SYN-REENTRY-'||n
 FROM generate_series(101,103) n;
INSERT INTO faculty_subjects(institution_id,faculty_id,subject_id,section_id,semester,academic_year)
 VALUES(pg_temp.k(11),pg_temp.k(24),pg_temp.k(71),pg_temp.k(51),1,'2026-2027');
INSERT INTO users(id,role,organization_id,institution_id,is_active,email) VALUES
 (pg_temp.k(25),'FACULTY',pg_temp.k(1),pg_temp.k(11),true,'other@schedule.invalid'),
 (pg_temp.k(26),'FACULTY',pg_temp.k(1),pg_temp.k(11),false,'inactive@schedule.invalid');
INSERT INTO timetable_slots(id,institution_id,section_id,subject_id,faculty_id,day,period,semester) VALUES
 (pg_temp.k(73),pg_temp.k(11),pg_temp.k(51),pg_temp.k(71),pg_temp.k(25),'Tuesday',1,1),
 (pg_temp.k(74),pg_temp.k(11),pg_temp.k(51),pg_temp.k(71),pg_temp.k(26),'Wednesday',1,1);
CREATE FUNCTION pg_temp.convert_schedule(p_unit jsonb, p_slot uuid DEFAULT pg_temp.k(72)) RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.admissions_convert_to_enrolment(pg_temp.k(101),pg_temp.k(21),jsonb_build_object(
 'program_id',pg_temp.k(41),'intake_id',pg_temp.k(91),'section_id',pg_temp.k(51),'trainer_id',pg_temp.k(24),
 'semester',1,'course_start',current_date-1,'course_end',current_date+60,
 'units',jsonb_build_array(jsonb_build_object('subject_id',pg_temp.k(71),'planned_start',current_date-1,'planned_end',current_date+60) || p_unit),
 'timetable',jsonb_build_array(jsonb_build_object('subject_id',pg_temp.k(71),'slot_id',p_slot))))
$$;
SELECT throws_ok($$SELECT pg_temp.convert_schedule(jsonb_build_object('planned_start',current_date-2))$$,'22023',NULL,'unit cannot start before accepted term');
SELECT throws_ok($$SELECT pg_temp.convert_schedule(jsonb_build_object('planned_end',current_date+61))$$,'22023',NULL,'unit cannot end after accepted term');
SELECT throws_ok($$SELECT pg_temp.convert_schedule('{"planned_start":null}')$$,'22023',NULL,'unit requires dates');
SELECT throws_ok($$SELECT pg_temp.convert_schedule(jsonb_build_object('trainer_id',pg_temp.k(25)))$$,'22023',NULL,'unit trainer must match selected duty');
SELECT throws_ok($$SELECT pg_temp.convert_schedule(jsonb_build_object('trainer_id',pg_temp.k(25)),pg_temp.k(73))$$,'22023',NULL,'matching duty alone is not a teaching assignment');
INSERT INTO faculty_subjects(institution_id,faculty_id,subject_id,section_id,semester,academic_year)
 VALUES(pg_temp.k(11),pg_temp.k(25),pg_temp.k(71),NULL,1,'2026-2027'),
 (pg_temp.k(11),pg_temp.k(26),pg_temp.k(71),pg_temp.k(51),1,'2026-2027');
SELECT throws_ok($$SELECT pg_temp.convert_schedule(jsonb_build_object('trainer_id',pg_temp.k(26)),pg_temp.k(74))$$,'22023',NULL,'inactive assigned faculty is rejected');
SELECT is((SELECT count(*)::int FROM enrolments WHERE source_application_id=pg_temp.k(101)),0,'invalid schedules do not allocate an enrolment');
SELECT is(pg_temp.convert_schedule(jsonb_build_object('trainer_id',pg_temp.k(25)),pg_temp.k(73))->>'idempotent','false','subject assignment with exact duty can use a different unit trainer');
SELECT is((SELECT trainer_id FROM enrolment_units WHERE enrolment_id=(SELECT id FROM enrolments WHERE source_application_id=pg_temp.k(101))),pg_temp.k(25),'stored trainer matches selected duty');
SELECT is((SELECT admission_year FROM students WHERE id=pg_temp.k(22)),extract(year from current_date-1)::int,'new provisional student gets accepted start year');
SELECT * FROM finish();
ROLLBACK;
