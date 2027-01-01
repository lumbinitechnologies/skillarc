-- Search runs with the caller's table permissions and row policies. The extra
-- predicates restrict results to destinations actually available to each role.
CREATE FUNCTION public.search_website(p_query text)
RETURNS TABLE(id uuid, type text, title text, subtitle text, href text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH actor AS (
    SELECT u.id,u.role,u.institution_id,u.department_id
    FROM public.users u WHERE u.id=auth.uid() AND u.is_active
  ), term AS (
    SELECT lower(btrim(p_query)) q
    WHERE length(btrim(p_query)) BETWEEN 2 AND 100
      AND p_query !~ '[[:cntrl:]]'
  ), people_ranked AS (
    SELECT row_number() OVER (PARTITION BY CASE WHEN u.role='STUDENT' THEN 'Student' ELSE 'Faculty' END ORDER BY lower(u.name),u.id) AS rank, u.id, CASE WHEN u.role='STUDENT' THEN 'Student' ELSE 'Faculty' END AS type,
      coalesce(u.name,'') AS title,coalesce(u.email,'') AS subtitle,
      CASE a.role WHEN 'INSTITUTION_ADMIN' THEN '/dashboard/institution-admin/'
        WHEN 'HOD' THEN '/dashboard/hod/' ELSE '/dashboard/program-head/' END ||
      CASE WHEN u.role='STUDENT' THEN 'students' WHEN a.role='PROGRAM_HEAD' THEN 'courses' ELSE 'faculty' END AS href
    FROM public.users u CROSS JOIN actor a CROSS JOIN term t
    WHERE u.is_active AND u.institution_id=a.institution_id
      AND u.role IN ('STUDENT','FACULTY','HOD','PROGRAM_HEAD')
      AND (strpos(lower(u.name),t.q)>0 OR strpos(lower(u.email),t.q)>0)
      AND (a.role='INSTITUTION_ADMIN' OR (a.role='HOD' AND (
          (u.role='STUDENT' AND EXISTS (SELECT FROM public.students s WHERE s.id=u.id
            AND s.institution_id=u.institution_id AND skillarc_private.hod_program(s.program_id,s.institution_id)))
          OR (u.role<>'STUDENT' AND u.department_id=a.department_id)))
        OR (a.role='PROGRAM_HEAD' AND u.role='STUDENT' AND EXISTS (
          SELECT FROM public.students s WHERE s.id=u.id AND skillarc_private.head_program(s.program_id))))
  ), people AS (
    SELECT id,type,title,subtitle,href FROM people_ranked WHERE rank<=5
    ORDER BY type,lower(title),id
  ), courses AS (
    SELECT s.id,'Course'::text AS type,coalesce(s.name,'') AS title,coalesce(s.code,'') AS subtitle,
      CASE WHEN a.role='INSTITUTION_ADMIN' THEN '/dashboard/institution-admin/subjects'
        WHEN a.role='PROGRAM_HEAD' AND skillarc_private.head_program(s.program_id) THEN '/dashboard/program-head/courses'
        WHEN a.role IN ('FACULTY','HOD','PROGRAM_HEAD') THEN '/dashboard/faculty/subjects/'||s.id::text
        ELSE '/dashboard/student/subjects/'||s.id::text END AS href
    FROM public.subjects s CROSS JOIN actor a CROSS JOIN term t
    WHERE s.institution_id=a.institution_id AND (strpos(lower(s.name),t.q)>0 OR strpos(lower(coalesce(s.code,'')),t.q)>0)
      AND (a.role='INSTITUTION_ADMIN' OR (a.role='HOD' AND skillarc_private.hod_program(s.program_id,s.institution_id))
        OR (a.role='PROGRAM_HEAD' AND skillarc_private.head_program(s.program_id))
        OR (a.role IN ('FACULTY','PROGRAM_HEAD') AND EXISTS (SELECT FROM public.faculty_subjects f
          WHERE f.faculty_id=a.id AND f.subject_id=s.id AND f.institution_id=s.institution_id))
        OR (a.role='STUDENT' AND public.current_user_can_access_student_subject(a.id,s.id,ARRAY[]::uuid[])))
    ORDER BY lower(s.name),s.id LIMIT 5
  ), departments AS (
    SELECT d.id,'Department'::text AS type,d.name AS title,''::text AS subtitle,'/dashboard/institution-admin/departments'::text AS href
    FROM public.departments d CROSS JOIN actor a CROSS JOIN term t
    WHERE a.role='INSTITUTION_ADMIN' AND d.institution_id=a.institution_id AND strpos(lower(d.name),t.q)>0
    ORDER BY lower(d.name),d.id LIMIT 5
  ), programs AS (
    SELECT p.id,'Program'::text AS type,p.name AS title,''::text AS subtitle,'/dashboard/institution-admin/programs'::text AS href
    FROM public.programs p CROSS JOIN actor a CROSS JOIN term t
    WHERE a.role='INSTITUTION_ADMIN' AND p.institution_id=a.institution_id AND strpos(lower(p.name),t.q)>0
    ORDER BY lower(p.name),p.id LIMIT 5
  )
  SELECT * FROM people UNION ALL SELECT * FROM courses UNION ALL SELECT * FROM departments UNION ALL SELECT * FROM programs
$$;
REVOKE ALL ON FUNCTION public.search_website(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.search_website(text) TO authenticated;
