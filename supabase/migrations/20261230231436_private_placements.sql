-- Applications retain the exact private document used to apply. A newer
-- profile, account change or closed drive cannot silently replace it.
ALTER TABLE public.companies
  ADD COLUMN revision integer NOT NULL DEFAULT 1,
  ADD COLUMN archived boolean NOT NULL DEFAULT false;
ALTER TABLE public.job_posts
  ADD COLUMN revision integer NOT NULL DEFAULT 1,
  ADD COLUMN closed boolean NOT NULL DEFAULT false;
CREATE TABLE skillarc_private.career_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  path text NOT NULL UNIQUE,
  filename text NOT NULL,
  stored_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(id,student_id)
);
CREATE TABLE skillarc_private.career_profiles (
  student_id uuid PRIMARY KEY,
  file_id uuid,
  revision integer NOT NULL DEFAULT 0,
  FOREIGN KEY(file_id,student_id) REFERENCES skillarc_private.career_files(id,student_id)
);
ALTER TABLE public.applications
  ADD COLUMN revision integer NOT NULL DEFAULT 1,
  ADD COLUMN handler_id uuid,
  ADD COLUMN career_file_id uuid,
  ADD COLUMN submitted_at timestamptz,
  ADD CONSTRAINT application_file_owner FOREIGN KEY(career_file_id,student_id)
    REFERENCES skillarc_private.career_files(id,student_id);

-- Do not assume historical applications are unique. The writer checks for
-- existing submissions, including legacy rows, after locking the posting.
CREATE UNIQUE INDEX one_verified_application_per_drive
  ON public.applications(job_post_id,student_id) WHERE career_file_id IS NOT NULL;
CREATE INDEX application_candidate_idx ON public.applications(student_id,job_post_id);
CREATE INDEX application_handler_idx ON public.applications(handler_id,career_file_id);
CREATE INDEX drive_scope_idx ON public.job_posts(institution_id,company_id);
CREATE INDEX IF NOT EXISTS career_company_scope_idx ON public.companies(institution_id);

CREATE TABLE skillarc_private.career_changes (
  actor uuid NOT NULL,
  request_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  operation text NOT NULL,
  arguments jsonb NOT NULL,
  result jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor,request_id)
);
ALTER TABLE skillarc_private.career_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE skillarc_private.career_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE skillarc_private.career_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.career_files,skillarc_private.career_profiles,
  skillarc_private.career_changes FROM PUBLIC,anon,authenticated,service_role;

-- A dated registration takes precedence over a historical section left on
-- the profile. Existing students without a dated history remain supported.
CREATE FUNCTION skillarc_private.active_campus_student(p_actor uuid,p_campus uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.students s
    JOIN public.institutions i ON i.id=s.institution_id
    JOIN public.users u ON u.id=s.id AND u.institution_id=i.id
    WHERE s.id=p_actor AND i.id=p_campus AND u.is_active AND u.role='STUDENT'
      AND s.withdrawn_on IS NULL
      AND (NOT EXISTS (SELECT FROM public.enrolments e WHERE e.student_id=s.id)
        OR EXISTS (
          SELECT FROM public.enrolments e
          WHERE e.student_id=s.id AND e.institution_id=i.id
            AND (s.program_id IS NULL OR e.program_id=s.program_id)
            AND e.status IN ('ENROLLED','ACTIVE')
            AND (now() AT TIME ZONE i.academic_time_zone)::date
              BETWEEN e.started_at AND coalesce(e.ended_at,'infinity'::date)
        ))
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.active_campus_student(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.recruiting_allowed(p_actor uuid,p_campus uuid,p_manage boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS(
    SELECT FROM public.users u
    JOIN public.institutions i ON i.id=p_campus
    JOIN public.organizations o ON o.id=i.organization_id
    WHERE u.id=p_actor AND u.is_active AND 'placements'=ANY(o.features)
      AND (u.role='SUPER_ADMIN' OR (u.role='ORG_ADMIN' AND u.organization_id=o.id)
        OR (u.institution_id=i.id AND (
          u.role='INSTITUTION_ADMIN' OR (NOT p_manage AND (
            u.role IN ('FACULTY','PROGRAM_HEAD','HOD') OR (
              u.role='STUDENT' AND skillarc_private.active_campus_student(u.id,i.id)
            )
          ))
        ))
      )
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.recruiting_allowed(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.my_careers(p_campus uuid,p_edit boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT skillarc_private.recruiting_allowed(auth.uid(),p_campus,p_edit)
$$;
REVOKE ALL ON FUNCTION skillarc_private.my_careers(uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.my_careers(uuid,boolean) TO authenticated;

CREATE FUNCTION skillarc_private.review_officer(p_actor uuid,p_campus uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS(SELECT FROM public.users u WHERE u.id=p_actor AND u.is_active
    AND u.role='INSTITUTION_ADMIN' AND u.institution_id=p_campus)
$$;
REVOKE ALL ON FUNCTION skillarc_private.review_officer(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.my_candidate_portal()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS(SELECT FROM public.users u WHERE u.id=auth.uid() AND u.role='STUDENT'
    AND skillarc_private.recruiting_allowed(u.id,u.institution_id,false))
$$;
REVOKE ALL ON FUNCTION skillarc_private.my_candidate_portal() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.my_candidate_portal() TO authenticated;

-- Keep the existing own-folder rule for legacy files. New submissions also
-- require a server-verified immutable version. Nobody can directly download
-- another applicant's file, including a current handler.
ALTER POLICY resumes_owner_select ON storage.objects USING (
  bucket_id='resumes' AND (storage.foldername(name))[1]='resumes'
    AND (storage.foldername(name))[2]=(SELECT auth.uid())::text
    AND (SELECT skillarc_private.my_candidate_portal())
);
ALTER POLICY resumes_owner_insert ON storage.objects WITH CHECK (
  bucket_id='resumes' AND (storage.foldername(name))[1]='resumes'
    AND (storage.foldername(name))[2]=(SELECT auth.uid())::text
    AND (SELECT skillarc_private.my_candidate_portal())
);
REVOKE ALL ON public.applications FROM PUBLIC,anon,authenticated;
GRANT SELECT(id,student_id,job_post_id,status,revision,submitted_at) ON public.applications TO authenticated;
CREATE POLICY own_recruiting_application ON public.applications AS RESTRICTIVE FOR SELECT TO authenticated
  USING (student_id=auth.uid() AND skillarc_private.my_candidate_portal() AND EXISTS(
    SELECT FROM public.job_posts p WHERE p.id=job_post_id AND p.institution_id=public.current_user_institution_id()
  ));

REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public.companies FROM PUBLIC,anon,authenticated;
REVOKE INSERT,DELETE,TRUNCATE,UPDATE ON public.job_posts FROM PUBLIC,anon,authenticated;
-- Preserve the established scoped direct edits used by existing contracts.
-- Identity, version, closure and campus changes require their explicit path.
GRANT SELECT ON public.job_posts,public.companies TO authenticated;
GRANT UPDATE(title,description,deadline) ON public.job_posts TO authenticated;
CREATE POLICY companies_feature ON public.companies AS RESTRICTIVE FOR SELECT TO authenticated
  USING (skillarc_private.my_careers(institution_id,false)
    AND (NOT archived OR skillarc_private.my_careers(institution_id,true)));
CREATE POLICY recruiting_drive_access ON public.job_posts AS RESTRICTIVE FOR SELECT TO authenticated
  USING (skillarc_private.my_careers(institution_id,false)
    AND EXISTS(SELECT FROM public.companies c WHERE c.id=company_id AND c.institution_id=job_posts.institution_id));
CREATE POLICY recruiting_drive_edit ON public.job_posts AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (skillarc_private.my_careers(institution_id,true)) WITH CHECK (skillarc_private.my_careers(institution_id,true));

CREATE FUNCTION skillarc_private.recruiting_revision()
RETURNS trigger LANGUAGE plpgsql SET search_path=''
AS $$
BEGIN
  IF NEW.institution_id IS DISTINCT FROM OLD.institution_id THEN
    RAISE EXCEPTION 'Cannot change campus' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='job_posts' THEN
    IF NEW.company_id IS DISTINCT FROM OLD.company_id THEN
      RAISE EXCEPTION 'Cannot change employer' USING ERRCODE='42501';
    END IF;
    IF nullif(btrim(NEW.title),'') IS NULL OR length(NEW.title)>180 OR length(NEW.description)>4000
      OR (NEW.deadline IS NOT NULL AND NOT isfinite(NEW.deadline)) THEN
      RAISE EXCEPTION 'Check posting' USING ERRCODE='23514';
    END IF;
  END IF;
  NEW.revision:=OLD.revision+1;
  RETURN NEW;
END
$$;
CREATE TRIGGER job_post_revision BEFORE UPDATE ON public.job_posts
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.recruiting_revision();
CREATE TRIGGER recruiting_partner_revision BEFORE UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.recruiting_revision();
REVOKE ALL ON FUNCTION skillarc_private.recruiting_revision() FROM PUBLIC,anon,authenticated;

-- The upload handler validates the actual bytes and chooses the path.
-- A direct Storage upload can never select an attachment for an application.
CREATE FUNCTION public.set_career_document(
  p_actor uuid,p_revision integer,p_path text,p_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  campus uuid;
  current_profile skillarc_private.career_profiles%ROWTYPE;
  doc uuid;
BEGIN
  SELECT s.institution_id INTO campus
    FROM public.students s JOIN public.users u ON u.id=s.id AND u.role='STUDENT'
    WHERE u.id=p_actor AND skillarc_private.recruiting_allowed(p_actor,s.institution_id,false)
    FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
  IF p_path IS NULL OR p_name IS NULL OR length(p_name)>180 OR length(p_name)<5
     OR p_path !~ ('^verified/'||campus::text||'/'||p_actor::text||'/[a-f0-9-]{36}[.](pdf|doc|docx)$')
     OR NOT EXISTS (SELECT FROM storage.objects f WHERE f.bucket_id='resumes' AND f.name=p_path)
     OR NOT EXISTS (SELECT FROM storage.buckets b WHERE b.id='resumes' AND NOT b.public) THEN
    RAISE EXCEPTION 'File unavailable' USING ERRCODE='23514';
  END IF;
  INSERT INTO skillarc_private.career_profiles(student_id) VALUES(p_actor) ON CONFLICT DO NOTHING;
  SELECT * INTO current_profile FROM skillarc_private.career_profiles WHERE student_id=p_actor FOR UPDATE;
  IF current_profile.revision IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'Profile changed' USING ERRCODE='40001';
  END IF;
  INSERT INTO skillarc_private.career_files(institution_id,student_id,path,filename)
    VALUES(campus,p_actor,p_path,p_name) RETURNING id INTO doc;
  UPDATE skillarc_private.career_profiles SET file_id=doc,revision=revision+1 WHERE student_id=p_actor;
  RETURN jsonb_build_object('id',doc,'revision',p_revision+1);
END
$$;
REVOKE ALL ON FUNCTION public.set_career_document(uuid,integer,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_career_document(uuid,integer,text,text) TO service_role;

CREATE FUNCTION public.can_read_career_document(p_actor uuid,p_path text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS(
    SELECT FROM skillarc_private.career_files f
    JOIN public.users u ON u.id=p_actor AND u.institution_id=f.institution_id
    WHERE f.path=p_path AND skillarc_private.recruiting_allowed(p_actor,f.institution_id,false)
      AND EXISTS (SELECT FROM storage.buckets b WHERE b.id='resumes' AND NOT b.public)
      AND (
        (u.role='STUDENT' AND u.id=f.student_id AND (
          EXISTS(SELECT FROM skillarc_private.career_profiles c WHERE c.file_id=f.id AND c.student_id=u.id)
          OR EXISTS(SELECT FROM public.applications a WHERE a.student_id=u.id AND a.career_file_id=f.id)
        )) OR
        (u.role='INSTITUTION_ADMIN' AND EXISTS(
          SELECT FROM public.applications a
          JOIN public.job_posts p ON p.id=a.job_post_id AND p.institution_id=f.institution_id
          JOIN public.companies c ON c.id=p.company_id AND c.institution_id=p.institution_id
          WHERE a.career_file_id=f.id AND a.student_id=f.student_id AND a.handler_id=u.id
            AND a.status IN ('APPLIED','SHORTLISTED')
            AND skillarc_private.recruiting_allowed(a.student_id,f.institution_id,false)
            AND EXISTS(SELECT FROM public.users applicant WHERE applicant.id=f.student_id AND applicant.role='STUDENT')
        ))
      )
  ) OR EXISTS(
    -- Retain earlier private links for the uploading student alone. An
    -- owner upload is never a verified version for a new application.
    SELECT FROM storage.objects o
    JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    JOIN public.users u ON u.id=p_actor AND u.role='STUDENT'
    WHERE o.bucket_id='resumes' AND o.name=p_path AND o.owner_id=u.id::text
      AND (storage.foldername(o.name))[1]='resumes'
      AND (storage.foldername(o.name))[2]=u.id::text
      AND skillarc_private.recruiting_allowed(u.id,u.institution_id,false)
  )
$$;
REVOKE ALL ON FUNCTION public.can_read_career_document(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_career_document(uuid,text) TO service_role;

CREATE FUNCTION skillarc_private.career_application_change(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE
  actor uuid:=auth.uid();
  action text:=p->>'action';
  expected integer:=(p->>'version')::integer;
  campus uuid;
  app public.applications%ROWTYPE;
  posting public.job_posts%ROWTYPE;
  attachment skillarc_private.career_files%ROWTYPE;
  today date;
BEGIN
  IF action IN ('apply','remove-resume') THEN
    SELECT s.institution_id INTO campus FROM public.students s JOIN public.users u ON u.id=s.id
      WHERE s.id=actor AND u.role='STUDENT' AND skillarc_private.recruiting_allowed(actor,s.institution_id,false)
      FOR UPDATE OF s;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;

    IF action='remove-resume' THEN
      UPDATE skillarc_private.career_profiles SET file_id=NULL,revision=revision+1
        WHERE student_id=actor AND revision=expected AND file_id=(p->>'document')::uuid;
      IF NOT FOUND THEN RAISE EXCEPTION 'Profile changed' USING ERRCODE='40001'; END IF;
      RETURN jsonb_build_object('id',p->>'document','revision',expected+1,'campus',campus);
    END IF;

    SELECT * INTO posting FROM public.job_posts WHERE id=(p->>'post')::uuid AND institution_id=campus
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM public.companies WHERE id=posting.company_id AND institution_id=campus
      AND NOT archived FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
    SELECT (clock_timestamp() AT TIME ZONE i.academic_time_zone)::date INTO today
      FROM public.institutions i WHERE i.id=campus;
    IF posting.revision IS DISTINCT FROM expected OR posting.closed OR today IS NULL
      OR posting.deadline IS NULL OR NOT isfinite(posting.deadline) OR posting.deadline<=today THEN
      RAISE EXCEPTION 'Check current drive' USING ERRCODE='40001';
    END IF;
    SELECT f.* INTO attachment FROM skillarc_private.career_profiles c
      JOIN skillarc_private.career_files f ON f.id=c.file_id AND f.student_id=c.student_id
      JOIN storage.objects o ON o.bucket_id='resumes' AND o.name=f.path
      WHERE c.student_id=actor AND f.id=(p->>'document')::uuid AND f.institution_id=campus
        AND public.can_read_career_document(actor,f.path)
      FOR UPDATE OF c;
    IF NOT FOUND OR EXISTS (SELECT FROM public.applications WHERE job_post_id=posting.id AND student_id=actor) THEN
      RAISE EXCEPTION 'Check current application and document' USING ERRCODE='40001';
    END IF;
    INSERT INTO public.applications(job_post_id,student_id,status,career_file_id,resume_url,submitted_at)
      VALUES(posting.id,actor,'APPLIED',attachment.id,'storage://resumes/'||attachment.path,clock_timestamp())
      RETURNING * INTO app;
  ELSE
    SELECT a.* INTO app FROM public.applications a
      JOIN public.job_posts d ON d.id=a.job_post_id
      JOIN public.companies c ON c.id=d.company_id AND c.institution_id=d.institution_id
      WHERE a.id=(p->>'application')::uuid
        AND skillarc_private.recruiting_allowed(actor,d.institution_id,false)
        AND ((action='withdraw' AND actor=a.student_id AND skillarc_private.my_candidate_portal())
          OR (action IN ('claim','release') AND skillarc_private.review_officer(actor,d.institution_id)))
      FOR UPDATE OF a;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
    SELECT institution_id INTO campus FROM public.job_posts WHERE id=app.job_post_id;
    IF app.revision IS DISTINCT FROM expected OR app.status IS NULL OR app.status NOT IN ('APPLIED','SHORTLISTED') THEN
      RAISE EXCEPTION 'Application changed' USING ERRCODE='40001';
    END IF;
    IF action='claim' THEN
      IF skillarc_private.review_officer(app.handler_id,campus)
        OR NOT skillarc_private.recruiting_allowed(app.student_id,campus,false)
        OR NOT EXISTS(SELECT FROM public.users u WHERE u.id=app.student_id AND u.role='STUDENT') THEN
        RAISE EXCEPTION 'Check current application' USING ERRCODE='40001';
      END IF;
      app.handler_id:=actor;
    ELSIF action='release' THEN
      IF app.handler_id IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
      app.handler_id:=NULL;
    ELSIF action='withdraw' THEN
      app.handler_id:=NULL;
      app.status:='WITHDRAWN';
    ELSE
      RAISE EXCEPTION 'Invalid change' USING ERRCODE='23514';
    END IF;
    UPDATE public.applications SET status=app.status,handler_id=app.handler_id,revision=revision+1
      WHERE id=app.id RETURNING * INTO app;
  END IF;
  RETURN jsonb_build_object('id',app.id,'revision',app.revision,'campus',campus);
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.career_application_change(jsonb) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.change_recruiter(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE
  action text:=p->>'action';
  target uuid:=(p->>'id')::uuid;
  expected integer:=(p->>'version')::integer;
  campus uuid;
  employer public.companies%ROWTYPE;
  listing public.job_posts%ROWTYPE;
  label text:=btrim(p->>'name');
  position_title text:=btrim(p->>'title');
  details text:=nullif(btrim(p->>'description'),'');
  site text:=nullif(btrim(p->>'website'),'');
  closing date:=nullif(p->>'deadline','')::date;
BEGIN
  IF length(details)>4000 OR length(site)>400
    OR (site IS NOT NULL AND site !~* '^https?://[a-z0-9][a-z0-9.-]*[.][a-z]{2,}([/?#][^[:space:]]*)?$')
    OR (p->>'deadline' IS NOT NULL AND p->>'deadline'<>'' AND p->>'deadline' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') THEN
    RAISE EXCEPTION 'Check posting details' USING ERRCODE='23514';
  END IF;
  IF action IN ('company','archive','restore') THEN
    campus:=(p->>'campus')::uuid;
    PERFORM 1 FROM public.institutions WHERE id=campus AND skillarc_private.my_careers(campus,true) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
    IF target IS NOT NULL THEN
      SELECT * INTO employer FROM public.companies WHERE id=target AND institution_id=campus FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
      IF employer.revision IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Company changed' USING ERRCODE='40001'; END IF;
    END IF;
    IF action='company' THEN
      IF nullif(label,'') IS NULL OR length(label)>180 THEN RAISE EXCEPTION 'Company name required' USING ERRCODE='23514'; END IF;
      IF EXISTS(SELECT FROM public.companies c WHERE c.institution_id=campus
          AND lower(btrim(c.name))=lower(label) AND c.id IS DISTINCT FROM target) THEN
        RAISE EXCEPTION 'Company already registered' USING ERRCODE='23505';
      END IF;
      IF target IS NULL THEN
        INSERT INTO public.companies(name,website,description,institution_id)
          VALUES(label,site,details,campus) RETURNING * INTO employer;
      ELSE
        UPDATE public.companies SET name=label,website=site,description=details WHERE id=target RETURNING * INTO employer;
      END IF;
    ELSE
      IF target IS NULL OR employer.archived=(action='archive') THEN
        RAISE EXCEPTION 'Check company state' USING ERRCODE='40001';
      END IF;
      UPDATE public.companies SET archived=(action='archive') WHERE id=target RETURNING * INTO employer;
    END IF;
    RETURN jsonb_build_object('id',employer.id,'revision',employer.revision,'campus',campus);
  END IF;

  IF action IS NULL OR action NOT IN ('drive','close','reopen') THEN
    RAISE EXCEPTION 'Invalid operation' USING ERRCODE='23514';
  END IF;
  IF target IS NOT NULL THEN
    SELECT * INTO listing FROM public.job_posts
      WHERE id=target AND skillarc_private.my_careers(institution_id,true) FOR UPDATE;
    IF NOT FOUND OR (action='drive' AND listing.company_id IS DISTINCT FROM (p->>'company')::uuid) THEN
      RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501';
    END IF;
    IF listing.revision IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Drive changed' USING ERRCODE='40001'; END IF;
  END IF;
  SELECT * INTO employer FROM public.companies
    WHERE id=coalesce(listing.company_id,(p->>'company')::uuid)
      AND skillarc_private.my_careers(institution_id,true) FOR SHARE;
  IF NOT FOUND OR (target IS NOT NULL AND listing.institution_id IS DISTINCT FROM employer.institution_id)
      OR (p?'campus' AND (p->>'campus')::uuid IS DISTINCT FROM employer.institution_id) THEN
    RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501';
  END IF;
  IF employer.archived AND action<>'close' THEN RAISE EXCEPTION 'Company archived' USING ERRCODE='40001'; END IF;
  IF action='drive' THEN
    IF nullif(position_title,'') IS NULL OR length(position_title)>180 OR (closing IS NOT NULL AND NOT isfinite(closing)) THEN
      RAISE EXCEPTION 'Check title or deadline' USING ERRCODE='23514';
    END IF;
    IF target IS NULL THEN
      INSERT INTO public.job_posts(company_id,institution_id,title,description,deadline)
        VALUES(employer.id,employer.institution_id,position_title,details,closing) RETURNING * INTO listing;
    ELSE
      UPDATE public.job_posts SET title=position_title,description=details,deadline=closing
        WHERE id=listing.id RETURNING * INTO listing;
    END IF;
  ELSE
    IF target IS NULL OR listing.closed=(action='close') OR
      (action='reopen' AND NOT EXISTS(SELECT FROM public.institutions i WHERE i.id=listing.institution_id
        AND listing.deadline>(clock_timestamp() AT TIME ZONE i.academic_time_zone)::date)) THEN
      RAISE EXCEPTION 'Check drive state' USING ERRCODE='40001';
    END IF;
    UPDATE public.job_posts SET closed=(action='close') WHERE id=target RETURNING * INTO listing;
  END IF;
  RETURN jsonb_build_object('id',listing.id,'revision',listing.revision,'campus',listing.institution_id);
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.change_recruiter(jsonb) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.career_change(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid:=auth.uid();
  operation text:=p->>'action';
  request_id uuid:=(p->>'request')::uuid;
  prior skillarc_private.career_changes%ROWTYPE;
  answer jsonb;
BEGIN
  PERFORM 1 FROM public.users u WHERE u.id=actor AND u.is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p)<>'object' OR pg_column_size(p)>16384 OR request_id IS NULL OR operation IS NULL THEN
    RAISE EXCEPTION 'Invalid request' USING ERRCODE='23514';
  END IF;
  SELECT * INTO prior FROM skillarc_private.career_changes r
    WHERE r.actor=auth.uid() AND r.request_id=(p->>'request')::uuid;
  IF FOUND THEN
    IF NOT skillarc_private.my_careers(prior.institution_id,false) THEN
      RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501';
    END IF;
    IF prior.arguments IS DISTINCT FROM p-'request' THEN RAISE EXCEPTION 'Request changed' USING ERRCODE='23505'; END IF;
    RETURN prior.result;
  END IF;
  IF operation IN ('remove-resume','apply','withdraw','claim','release') THEN
    answer:=skillarc_private.career_application_change(p);
  ELSE
    answer:=skillarc_private.change_recruiter(p);
  END IF;
  INSERT INTO skillarc_private.career_changes(actor,request_id,institution_id,operation,arguments,result)
    VALUES(actor,request_id,(answer->>'campus')::uuid,operation,p-'request',answer-'campus');
  RETURN answer-'campus';
END
$$;
REVOKE ALL ON FUNCTION public.career_change(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.career_change(jsonb) TO authenticated;

-- Return only the fields these views use. No contact list, grades, inferred
-- eligibility or documents for general reporting and posting managers.
CREATE FUNCTION public.career_board()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  WITH viewer AS MATERIALIZED (
    SELECT id,role FROM public.users WHERE id=auth.uid() AND is_active
  ), sites AS MATERIALIZED (
    SELECT i.id,i.name,(now() AT TIME ZONE i.academic_time_zone)::date AS today
    FROM public.institutions i WHERE skillarc_private.my_careers(i.id,false)
  ), partners AS MATERIALIZED (
    SELECT c.id,c.institution_id,c.name,c.description,c.website,c.archived,c.revision FROM public.companies c
    JOIN sites i ON i.id=c.institution_id
  ), vacancies AS MATERIALIZED (
    SELECT d.id,d.company_id,d.institution_id,d.title,d.description,d.deadline,d.closed,d.revision,
      c.name AS company_name,c.archived,i.name AS campus,i.today,
      NOT d.closed AND NOT c.archived AND i.today IS NOT NULL AND d.deadline IS NOT NULL
        AND isfinite(d.deadline) AND d.deadline>i.today AS open
    FROM public.job_posts d JOIN sites i ON i.id=d.institution_id
    JOIN partners c ON c.id=d.company_id AND c.institution_id=i.id
  ), audience AS MATERIALIZED (
    SELECT s.id,person.name,s.institution_id,pr.name AS program,s.admission_year AS year,
      (SELECT v.company_name FROM public.applications a JOIN vacancies v ON v.id=a.job_post_id
        WHERE a.student_id=s.id AND v.institution_id=s.institution_id AND a.status='SELECTED'
        ORDER BY a.submitted_at DESC NULLS LAST,a.id LIMIT 1) AS company
    FROM public.students s JOIN sites i ON i.id=s.institution_id
    JOIN public.users person ON person.id=s.id AND person.institution_id=i.id AND person.is_active AND person.role='STUDENT'
    LEFT JOIN public.programs pr ON pr.id=s.program_id AND pr.institution_id=i.id
    CROSS JOIN viewer u
    WHERE skillarc_private.active_campus_student(s.id,i.id) AND (
      u.role IN ('INSTITUTION_ADMIN','ORG_ADMIN','SUPER_ADMIN')
      OR (u.role='HOD' AND skillarc_private.hod_program(s.program_id,i.id))
      OR (u.role='PROGRAM_HEAD' AND skillarc_private.head_program(s.program_id))
      OR (u.role='FACULTY' AND EXISTS(
        SELECT FROM public.sections sc WHERE sc.id=s.section_id AND sc.institution_id=i.id
          AND sc.program_id=s.program_id AND (sc.faculty_advisor_id=u.id OR EXISTS(
            SELECT FROM public.faculty_subjects fs JOIN public.subjects sub ON sub.id=fs.subject_id
              AND sub.program_id=sc.program_id AND sub.institution_id=sc.institution_id
            WHERE fs.faculty_id=u.id AND fs.section_id=sc.id AND fs.institution_id=sc.institution_id
          ))
      ))
    )
  ), entries AS (
    SELECT a.id,a.status,a.revision,a.job_post_id AS post,v.title,v.company_name,a.submitted_at,
      CASE WHEN u.role='STUDENT' THEN 'applicant'
        WHEN a.status NOT IN ('APPLIED','SHORTLISTED') THEN 'finished'
        WHEN a.handler_id=u.id THEN 'mine'
        WHEN skillarc_private.review_officer(a.handler_id,v.institution_id) THEN 'other'
        WHEN skillarc_private.active_campus_student(stu.id,v.institution_id) THEN 'available' ELSE 'unavailable' END AS handling,
      CASE WHEN u.role='INSTITUTION_ADMIN' AND a.handler_id=u.id AND a.status IN ('APPLIED','SHORTLISTED')
        AND skillarc_private.active_campus_student(stu.id,v.institution_id) THEN applicant.name END AS candidate,
      CASE WHEN f.id IS NOT NULL AND public.can_read_career_document(u.id,f.path)
        AND (a.student_id=u.id OR (u.role='INSTITUTION_ADMIN' AND a.handler_id=u.id AND a.status IN ('APPLIED','SHORTLISTED')))
        THEN jsonb_build_object('path',f.path,'name',f.filename) END AS document
    FROM public.applications a JOIN vacancies v ON v.id=a.job_post_id
    JOIN public.students stu ON stu.id=a.student_id AND stu.institution_id=v.institution_id
    JOIN public.users applicant ON applicant.id=stu.id AND applicant.institution_id=stu.institution_id AND applicant.role='STUDENT'
    CROSS JOIN viewer u
    LEFT JOIN skillarc_private.career_files f ON f.id=a.career_file_id AND f.student_id=a.student_id
    WHERE (u.role='STUDENT' AND a.student_id=u.id) OR u.role='INSTITUTION_ADMIN'
  )
  SELECT jsonb_build_object(
    'role',u.role,
    'campuses',coalesce((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.name,i.id) FROM sites i),'[]'::jsonb),
    'companies',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.name,c.id) FROM partners c
      WHERE NOT c.archived OR u.role IN ('INSTITUTION_ADMIN','ORG_ADMIN','SUPER_ADMIN')),'[]'::jsonb),
    'drives',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.deadline,d.title,d.id) FROM vacancies d
      WHERE NOT d.archived OR u.role IN ('INSTITUTION_ADMIN','ORG_ADMIN','SUPER_ADMIN')
        OR EXISTS(SELECT FROM entries e WHERE e.post=d.id)),'[]'::jsonb),
    'students',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.name,s.id) FROM audience s),'[]'::jsonb),
    'applications',coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.submitted_at DESC NULLS LAST,a.id)
      FROM entries a),'[]'::jsonb),
    'profile',CASE WHEN u.role='STUDENT' THEN (
      SELECT jsonb_build_object('id',f.id,'path',f.path,'name',f.filename,'revision',coalesce(c.revision,0))
      FROM (SELECT u.id AS owner) me
      LEFT JOIN skillarc_private.career_profiles c ON c.student_id=me.owner
      LEFT JOIN skillarc_private.career_files f ON f.id=c.file_id AND f.student_id=me.owner
        AND public.can_read_career_document(me.owner,f.path)
    ) END
  ) FROM viewer u WHERE EXISTS(SELECT FROM sites)
$$;
REVOKE ALL ON FUNCTION public.career_board() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.career_board() TO authenticated;

-- Practice requests check the live license without loading a roster,
-- résumé, posting or application into the task service.
CREATE FUNCTION public.career_practice_role()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT role::text FROM public.users
  WHERE id=auth.uid() AND is_active AND EXISTS(
    SELECT FROM public.institutions i WHERE skillarc_private.my_careers(i.id,false)
  )
$$;
REVOKE ALL ON FUNCTION public.career_practice_role() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.career_practice_role() TO authenticated;
