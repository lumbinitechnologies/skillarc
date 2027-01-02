-- No web or mobile client uses the optional GraphQL API. Stop on any
-- dependent object. Keep REST table grants and RLS unchanged.
DROP EXTENSION IF EXISTS pg_graphql RESTRICT;

-- This schema must stay outside the PostgREST exposed schemas. Never add
-- authenticated USAGE to skillarc_private, which also has unchecked helpers.
CREATE SCHEMA skillarc_rpc;
REVOKE ALL ON SCHEMA skillarc_rpc FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA skillarc_rpc TO authenticated, service_role;

-- Keep each original OID and policy dependency. Only wrap the reviewed
-- signatures. Copy names, defaults, table outputs and volatility for PostgREST.
DO $move$
DECLARE
  signature text;
  original record;
  call_args text;
  wrapper regprocedure;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'academic_result_history(uuid)',
    'administration_directory()',
    'advisor_leave_identities(uuid[])',
    'billing_statement(uuid,uuid)',
    'can_build_timetable(uuid)',
    'can_publish_knowledge_document(uuid,uuid,uuid,uuid,uuid,text)',
    'career_board()',
    'career_change(jsonb)',
    'career_practice_role()',
    'change_academic_results(jsonb)',
    'change_timetable_slot(jsonb)',
    'copy_timetable_week(uuid,uuid,jsonb)',
    'course_attempt(uuid,uuid,text,integer,jsonb,text,text,integer)',
    'create_installment_plan(uuid,uuid,numeric,integer,date)',
    'current_user_can_access_institution(uuid)',
    'current_user_can_access_student_section(uuid,uuid,uuid)',
    'current_user_can_access_student_subject(uuid,uuid,uuid[])',
    'current_user_can_manage_assignment(uuid,uuid[])',
    'current_user_can_manage_subject(uuid,uuid)',
    'current_user_can_read_attendance_session(uuid)',
    'current_user_can_read_subject(uuid)',
    'current_user_has_section_subject_relationship(uuid,uuid)',
    'current_user_institution_id()',
    'current_user_organization_id()',
    'current_user_role()',
    'event_board(uuid)',
    'event_change(jsonb)',
    'event_roster(uuid)',
    'has_assigned_teaching_class()',
    'is_meeting_host(uuid,uuid)',
    'is_meeting_participant(uuid,uuid)',
    'my_course_comparisons(uuid[])',
    'my_project_classes()',
    'my_project_teams()',
    'project_team_roster(uuid,uuid)',
    'publish_project_teams(uuid,uuid,uuid,text,text,jsonb)',
    'record_invoice_payment(uuid,uuid,numeric,numeric,text)',
    'remove_timetable_week(uuid,jsonb,timestamp with time zone)',
    'revise_project_team(uuid,uuid,integer,text,uuid[])',
    'save_attendance_register(uuid,uuid,date,integer,uuid,integer,text,text,jsonb)',
    'send_team_notice(uuid,uuid,integer,uuid,text,text)',
    'set_campus_teaching(uuid,uuid[])',
    'start_scheduled_classroom(uuid)',
    'submission_versions(uuid)',
    'submit_coursework(uuid,uuid,integer,text,text,text,jsonb)',
    'submitted_file_versions(text)',
    'user_is_in_current_tenant(uuid)',
    'user_is_linked_student(uuid)'
  ] LOOP
    SELECT p.*, pg_get_function_arguments(p.oid) AS arguments,
           pg_get_function_result(p.oid) AS result,
           has_function_privilege('service_role', p.oid, 'execute') AS service
    INTO STRICT original FROM pg_proc p
    WHERE p.oid = ('public.' || signature)::regprocedure AND p.prosecdef
      AND p.proowner = 'postgres'::regrole AND p.prokind = 'f'
      AND NOT p.proisstrict AND p.provolatile IN ('s', 'v')
      AND has_function_privilege('authenticated', p.oid, 'execute')
      AND NOT has_function_privilege('anon', p.oid, 'execute');

    SELECT coalesce(string_agg('$' || i, ', ' ORDER BY i), '')
    INTO call_args FROM generate_series(1, original.pronargs) AS i;

    EXECUTE format('ALTER FUNCTION public.%s SET SCHEMA skillarc_rpc', signature);
    EXECUTE format('REVOKE ALL ON FUNCTION skillarc_rpc.%s FROM PUBLIC, anon', signature);
    EXECUTE format(
      'CREATE FUNCTION public.%I(%s) RETURNS %s LANGUAGE sql %s
       SECURITY INVOKER SET search_path = '''' AS %L',
      original.proname, original.arguments, original.result,
      CASE original.provolatile WHEN 's' THEN 'STABLE' ELSE 'VOLATILE' END,
      format('SELECT %sskillarc_rpc.%I(%s)',
             CASE WHEN original.proretset THEN '* FROM ' ELSE '' END,
             original.proname, call_args)
    );
    wrapper := ('public.' || signature)::regprocedure;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', wrapper);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', wrapper);
    IF original.service THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', wrapper);
    END IF;
  END LOOP;
END
$move$;

NOTIFY pgrst, 'reload schema';
