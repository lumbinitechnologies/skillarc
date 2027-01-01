-- Reserve before Auth. A repeat must describe exactly the same operation.
-- Keep a digest instead of duplicating student and guardian details here.
CREATE TABLE skillarc_private.campus_identity_reservations (
  email text PRIMARY KEY,
  actor uuid NOT NULL,
  actor_role text NOT NULL,
  actor_revision integer NOT NULL,
  organization_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  descriptor bytea NOT NULL,
  binding uuid NOT NULL DEFAULT gen_random_uuid(),
  guardian_email text UNIQUE,
  guardian_binding uuid,
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  target_id uuid,
  guardian_id uuid
);
-- A removed link must not be restored by uploading the old file again.
CREATE TABLE skillarc_private.campus_identity_links (
  parent_id uuid NOT NULL,
  student_id uuid NOT NULL,
  PRIMARY KEY(parent_id,student_id)
);
ALTER TABLE skillarc_private.campus_identity_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE skillarc_private.campus_identity_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.campus_identity_reservations,skillarc_private.campus_identity_links
  FROM PUBLIC,anon,authenticated,service_role;

-- Never claim a pre-existing Auth user by address, including on a first attempt.
-- Count all marker matches, even a second one at a different email.
CREATE FUNCTION skillarc_private.campus_invited_subject(address text,marker uuid,reserved timestamptz)
RETURNS uuid LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  identity_row auth.users%ROWTYPE;
  subject uuid;
BEGIN
  IF EXISTS (SELECT FROM public.users WHERE lower(btrim(email))=address) THEN RAISE unique_violation; END IF;
  FOR identity_row IN SELECT * FROM auth.users
    WHERE lower(btrim(email))=address OR raw_user_meta_data->>'campus_reservation'=marker::text FOR UPDATE
  LOOP
    IF subject IS NOT NULL OR lower(identity_row.email) IS DISTINCT FROM address
      OR identity_row.raw_user_meta_data->>'campus_reservation' IS DISTINCT FROM marker::text
      OR identity_row.invited_at IS NULL OR identity_row.created_at IS NULL
      OR identity_row.created_at<reserved OR identity_row.last_sign_in_at IS NOT NULL
      OR identity_row.email_confirmed_at IS NOT NULL OR identity_row.deleted_at IS NOT NULL
      OR identity_row.banned_until>clock_timestamp()
      OR EXISTS (SELECT FROM public.users WHERE id=identity_row.id)
    THEN RAISE unique_violation; END IF;
    subject:=identity_row.id;
  END LOOP;
  RETURN subject;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.campus_invited_subject(text,uuid,timestamptz)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.provision_campus_identity(
  p_actor uuid,p_organization uuid,p_institution uuid,p_details jsonb,p_complete jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a public.users%ROWTYPE;
  r skillarc_private.campus_identity_reservations%ROWTYPE;
  campus text;
  features text[];
  source text:=p_details->>'source';
  target_role text:=p_details->>'role';
  address text:=p_details->>'email';
  fingerprint bytea:=sha256(convert_to(p_details::text,'UTF8'));
  placement jsonb:=p_details->'placement';
  program uuid:=(placement->>'program_id')::uuid;
  section uuid:=(placement->>'section_id')::uuid;
  faculty jsonb:=p_details->'faculty';
  department uuid:=(faculty->>'department')::uuid;
  employee text:=nullif(faculty->>'employee','');
  guardian jsonb:=p_details->'guardian';
  guardian_address text:=guardian->>'email';
  parent uuid:=(guardian->>'existing_id')::uuid;
  child uuid:=(p_details->>'child')::uuid;
  relationship_name text:=coalesce(guardian->>'relationship',p_details->>'relationship');
  existing_parent uuid:=(p_details->>'existing_id')::uuid;
  subject uuid;
  permission uuid;
  linked boolean:=false;
BEGIN
  SELECT * INTO a FROM public.users WHERE id=p_actor AND is_active AND (
    (role='INSTITUTION_ADMIN' AND organization_id=p_organization AND institution_id=p_institution)
    OR (source IN ('import','guardian') AND (role='SUPER_ADMIN'
      OR (role='ORG_ADMIN' AND organization_id=p_organization)))) FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT i.name,o.features INTO campus,features FROM public.institutions i
    JOIN public.organizations o ON o.id=i.organization_id
    WHERE i.id=p_institution AND o.id=p_organization FOR SHARE OF i,o;
  IF NOT FOUND OR (target_role='STUDENT' AND NOT coalesce('direct_onboarding'=ANY(features),false))
    THEN RAISE insufficient_privilege; END IF;
  IF source IS NULL OR source NOT IN ('invite','create','import','guardian')
    OR target_role IS NULL OR target_role NOT IN ('STUDENT','FACULTY','PROGRAM_HEAD','HOD','PARENT')
    OR nullif(btrim(p_details->>'name'),'') IS NULL OR nullif(address,'') IS NULL OR address<>lower(btrim(address))
    OR (source='invite' AND target_role='PARENT')
    OR (source='create' AND target_role IN ('HOD','PROGRAM_HEAD'))
    OR (source='guardian' AND (target_role<>'PARENT' OR child IS NULL))
    OR (source<>'import' AND (faculty->>'builder')::boolean)
    OR (p_details->>'faculty' IS NOT NULL AND target_role NOT IN ('FACULTY','PROGRAM_HEAD','HOD'))
    OR (p_details->>'placement' IS NOT NULL AND target_role<>'STUDENT')
    OR (guardian_address IS NOT NULL AND (target_role<>'STUDENT' OR guardian_address=address
      OR guardian_address<>lower(btrim(guardian_address)) OR nullif(btrim(guardian->>'name'),'') IS NULL))
    OR (child IS NOT NULL AND (target_role<>'PARENT' OR source NOT IN ('import','guardian')))
    OR (existing_parent IS NOT NULL AND (child IS NULL OR p_complete IS NOT NULL))
    OR ((guardian_address IS NOT NULL OR child IS NOT NULL)
      AND coalesce(relationship_name,'') NOT IN ('Father','Mother','Guardian','Other'))
    THEN RAISE invalid_parameter_value; END IF;

  -- Take address locks in a consistent order, shared with directory invitations.
  PERFORM pg_advisory_xact_lock(88457,hashtext(v))
    FROM unnest(ARRAY[address,guardian_address]) v WHERE v IS NOT NULL ORDER BY v;
  IF department IS NOT NULL THEN
    PERFORM FROM public.departments WHERE id=department AND institution_id=p_institution FOR SHARE;
    IF NOT FOUND THEN RAISE foreign_key_violation; END IF;
  END IF;
  IF program IS NOT NULL THEN
    PERFORM FROM public.programs WHERE id=program AND institution_id=p_institution FOR SHARE;
    IF NOT FOUND THEN RAISE foreign_key_violation; END IF;
  END IF;
  IF section IS NOT NULL THEN
    PERFORM FROM public.sections WHERE id=section AND institution_id=p_institution
      AND program_id IS NOT DISTINCT FROM program AND (semester IS NULL OR semester=(placement->>'semester')::integer) FOR SHARE;
    IF NOT FOUND THEN RAISE foreign_key_violation; END IF;
  END IF;
  IF child IS NOT NULL THEN
    PERFORM FROM public.users u JOIN public.students s ON s.id=u.id WHERE u.id=child
      AND u.is_active AND u.role='STUDENT' AND u.organization_id=p_organization
      AND u.institution_id=p_institution AND s.institution_id=p_institution FOR SHARE OF u,s;
    IF NOT FOUND THEN RAISE foreign_key_violation; END IF;
  END IF;
  IF existing_parent IS NOT NULL OR parent IS NOT NULL THEN
    parent:=coalesce(existing_parent,parent);
    PERFORM FROM public.users WHERE id=parent AND is_active AND role='PARENT'
      AND institution_id=p_institution AND organization_id=p_organization
      AND lower(btrim(email))=coalesce(guardian_address,address) FOR UPDATE;
    IF NOT FOUND THEN RAISE foreign_key_violation; END IF;
  END IF;

  IF existing_parent IS NULL THEN
    SELECT * INTO r FROM skillarc_private.campus_identity_reservations WHERE email=address FOR UPDATE;
    IF NOT FOUND THEN
      IF p_complete IS NOT NULL OR EXISTS (
        SELECT FROM skillarc_private.campus_identity_reservations
        WHERE guardian_email=address OR (parent IS NULL AND guardian_address IN (email,guardian_email))
      ) THEN RAISE unique_violation; END IF;
      INSERT INTO skillarc_private.campus_identity_reservations
        (email,actor,actor_role,actor_revision,organization_id,institution_id,descriptor,guardian_email,guardian_binding)
      VALUES(address,a.id,a.role,a.membership_revision,p_organization,p_institution,fingerprint,
        CASE WHEN parent IS NULL THEN guardian_address END,
        CASE WHEN parent IS NULL AND guardian_address IS NOT NULL THEN gen_random_uuid() END)
      RETURNING * INTO r;
    END IF;
    IF r.target_id IS NOT NULL OR r.actor<>a.id OR r.actor_role<>a.role OR r.actor_revision<>a.membership_revision
      OR r.organization_id<>p_organization OR r.institution_id<>p_institution OR r.descriptor<>fingerprint
      THEN RAISE unique_violation; END IF;
    subject:=skillarc_private.campus_invited_subject(address,r.binding,r.reserved_at);
    IF r.guardian_binding IS NOT NULL THEN
      parent:=skillarc_private.campus_invited_subject(guardian_address,r.guardian_binding,r.reserved_at);
    END IF;
    IF p_complete IS NULL THEN
      RETURN jsonb_build_object('binding',r.binding,'guardian_binding',r.guardian_binding,
        'id',subject,'guardian_id',parent,'campus',campus);
    END IF;
    IF subject IS NULL OR subject IS DISTINCT FROM (p_complete->>'id')::uuid
      OR (r.guardian_binding IS NOT NULL AND parent IS NULL)
      OR parent IS DISTINCT FROM (p_complete->>'guardian_id')::uuid THEN RAISE unique_violation; END IF;

    -- Serialize the final campus-local identifier checks with other imports.
    PERFORM pg_advisory_xact_lock(88458,hashtext(p_institution::text));
    IF EXISTS (SELECT FROM public.staff WHERE institution_id=p_institution AND lower(employee_id)=lower(employee))
      OR EXISTS (SELECT FROM public.students WHERE institution_id=p_institution
        AND lower(registration_number)=lower(placement->>'registration_number')) THEN RAISE unique_violation; END IF;
    INSERT INTO public.users(id,email,name,phone,role,institution_id,organization_id,department_id,is_active)
      VALUES(subject,address,p_details->>'name',p_details->>'phone',target_role,p_institution,p_organization,department,true);
    IF target_role='STUDENT' THEN
      INSERT INTO public.students(id,institution_id,program_id,section_id,semester,registration_number,admission_year,dob,gender)
        VALUES(subject,p_institution,program,section,(placement->>'semester')::integer,placement->>'registration_number',
          (placement->>'admission_year')::integer,(placement->>'dob')::date,placement->>'gender');
      child:=subject;
      IF r.guardian_binding IS NOT NULL THEN
        INSERT INTO public.users(id,email,name,phone,role,institution_id,organization_id,is_active)
          VALUES(parent,guardian_address,guardian->>'name',guardian->>'phone','PARENT',p_institution,p_organization,true);
      END IF;
    ELSIF target_role='PARENT' THEN
      parent:=subject;
    ELSE
      IF employee IS NOT NULL THEN
        INSERT INTO public.staff(id,institution_id,employee_id) VALUES(subject,p_institution,employee);
      END IF;
      IF (faculty->>'builder')::boolean THEN
        INSERT INTO public.permissions(name) VALUES('timetable_builder') ON CONFLICT(name) DO NOTHING;
        SELECT id INTO permission FROM public.permissions WHERE name='timetable_builder';
        INSERT INTO public.user_permissions(user_id,permission_id) VALUES(subject,permission);
      END IF;
    END IF;
    UPDATE skillarc_private.campus_identity_reservations SET target_id=subject,
      guardian_id=CASE WHEN target_role='STUDENT' THEN parent END WHERE email=address;
  END IF;

  IF parent IS NOT NULL AND child IS NOT NULL THEN
    PERFORM FROM public.parent_student_relations WHERE parent_id=parent AND student_id=child FOR UPDATE;
    IF FOUND THEN
      IF EXISTS (SELECT FROM public.parent_student_relations WHERE parent_id=parent AND student_id=child
        AND relationship IS DISTINCT FROM relationship_name) THEN RAISE unique_violation; END IF;
    ELSE
      INSERT INTO skillarc_private.campus_identity_links(parent_id,student_id) VALUES(parent,child);
      INSERT INTO public.parent_student_relations(parent_id,student_id,relationship) VALUES(parent,child,relationship_name);
      linked:=true;
    END IF;
  END IF;
  RETURN jsonb_build_object('id',coalesce(subject,existing_parent),'linked',linked);
END $$;
REVOKE ALL ON FUNCTION public.provision_campus_identity(uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.provision_campus_identity(uuid,uuid,uuid,jsonb,jsonb) TO service_role;
