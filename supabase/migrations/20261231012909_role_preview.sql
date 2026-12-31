-- Navigation previews are never database role switches. Only the application
-- server may present both digests for a verified, active operator.
CREATE TABLE skillarc_private.role_previews (
  actor uuid NOT NULL,
  sign_in text NOT NULL CHECK(sign_in ~ '^[a-f0-9]{64}$'),
  credential text NOT NULL CHECK(credential ~ '^[a-f0-9]{64}$'),
  selected_role text NOT NULL CHECK(selected_role IN ('ORG_ADMIN','INSTITUTION_ADMIN','FACULTY','STUDENT','HOD','PROGRAM_HEAD','PARENT')),
  organization_id uuid NOT NULL,
  institution_id uuid,
  target uuid,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes',
  PRIMARY KEY(actor,sign_in),
  CHECK((selected_role='ORG_ADMIN')=(institution_id IS NULL)),
  CHECK(selected_role IN ('INSTITUTION_ADMIN','ORG_ADMIN') OR target IS NOT NULL)
);
CREATE INDEX role_preview_target ON skillarc_private.role_previews(target);
CREATE INDEX role_preview_campus ON skillarc_private.role_previews(institution_id);
CREATE INDEX role_preview_owner ON skillarc_private.role_previews(organization_id);
ALTER TABLE skillarc_private.role_previews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.role_previews FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION skillarc_private.preview_event(p skillarc_private.role_previews,operation text)
RETURNS void LANGUAGE sql SET search_path=''
AS $$
  INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,created_at,metadata)
  VALUES(p.actor,operation,'IMPERSONATION',coalesce(p.target,p.institution_id,p.organization_id),
    clock_timestamp() AT TIME ZONE 'UTC',
    jsonb_strip_nulls(jsonb_build_object('organization_id',p.organization_id,'institution_id',p.institution_id,
      'role',p.selected_role,'named',p.target IS NOT NULL,'expiry',p.expires_at)))
$$;
REVOKE ALL ON FUNCTION skillarc_private.preview_event(skillarc_private.role_previews,text) FROM PUBLIC,anon,authenticated,service_role;

-- A restored membership must never revive a previous preview. This also covers
-- changes that occur between two requests. The independent operator sign-in
-- continues to have its ordinary privileges outside the preview.
CREATE FUNCTION skillarc_private.retire_role_previews()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  prior skillarc_private.role_previews%ROWTYPE;
BEGIN
  FOR prior IN DELETE FROM skillarc_private.role_previews
    WHERE (TG_TABLE_NAME='users' AND (actor=OLD.id OR target=OLD.id))
      OR (TG_TABLE_NAME='institutions' AND institution_id=OLD.id)
      OR (TG_TABLE_NAME='organizations' AND organization_id=OLD.id)
    RETURNING *
  LOOP
    IF prior.expires_at>clock_timestamp() AND EXISTS(SELECT FROM public.users WHERE id=prior.actor) THEN
      PERFORM skillarc_private.preview_event(prior,'PREVIEW_REVOKED');
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.retire_role_previews() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER preview_membership AFTER UPDATE OF organization_id,institution_id,role,is_active,department_id ON public.users
  FOR EACH ROW WHEN ((NEW.organization_id,NEW.institution_id,NEW.role,NEW.is_active,NEW.department_id)
    IS DISTINCT FROM (OLD.organization_id,OLD.institution_id,OLD.role,OLD.is_active,OLD.department_id))
  EXECUTE FUNCTION skillarc_private.retire_role_previews();
CREATE TRIGGER preview_ownership AFTER UPDATE OF organization_id ON public.institutions
  FOR EACH ROW WHEN (NEW.organization_id IS DISTINCT FROM OLD.organization_id)
  EXECUTE FUNCTION skillarc_private.retire_role_previews();
CREATE TRIGGER preview_removed_user AFTER DELETE ON public.users
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.retire_role_previews();
CREATE TRIGGER preview_removed_site AFTER DELETE ON public.institutions
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.retire_role_previews();
CREATE TRIGGER preview_removed_owner AFTER DELETE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.retire_role_previews();

CREATE FUNCTION public.begin_role_preview(p_actor uuid,p_session text,p_credential text,p jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  selected text:=p->>'role';
  owner_id uuid:=(p->>'organization_id')::uuid;
  campus uuid:=(p->>'institution_id')::uuid;
  person uuid:=(p->>'user_id')::uuid;
  previous skillarc_private.role_previews%ROWTYPE;
  next_view skillarc_private.role_previews%ROWTYPE;
BEGIN
  PERFORM FROM public.users WHERE id=p_actor AND is_active AND role='SUPER_ADMIN' FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF p IS NULL OR jsonb_typeof(p)<>'object' OR p-ARRAY['role','organization_id','institution_id','user_id']<>'{}'
    OR p_session IS NULL OR p_session !~ '^[a-f0-9]{64}$' OR p_credential IS NULL OR p_credential !~ '^[a-f0-9]{64}$'
    OR owner_id IS NULL OR selected IS NULL
    OR selected NOT IN ('ORG_ADMIN','INSTITUTION_ADMIN','FACULTY','STUDENT','HOD','PROGRAM_HEAD','PARENT')
    OR (selected='ORG_ADMIN')<>(campus IS NULL)
    OR (person IS NULL AND selected NOT IN ('INSTITUTION_ADMIN','ORG_ADMIN')) THEN
    RAISE invalid_parameter_value;
  END IF;
  PERFORM FROM public.organizations WHERE id=owner_id FOR SHARE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  IF campus IS NOT NULL THEN
    PERFORM FROM public.institutions WHERE id=campus AND organization_id=owner_id FOR SHARE;
    IF NOT FOUND THEN RAISE no_data_found; END IF;
  END IF;
  IF person IS NOT NULL THEN
    PERFORM FROM public.users WHERE id=person AND role=selected AND is_active AND organization_id=owner_id
      AND institution_id IS NOT DISTINCT FROM campus FOR SHARE;
    IF NOT FOUND THEN RAISE no_data_found; END IF;
  END IF;
  DELETE FROM skillarc_private.role_previews WHERE actor=p_actor AND expires_at<=clock_timestamp();
  DELETE FROM skillarc_private.role_previews WHERE actor=p_actor AND sign_in=p_session RETURNING * INTO previous;
  IF FOUND THEN
    IF previous.credential=p_credential THEN RAISE unique_violation; END IF;
    PERFORM skillarc_private.preview_event(previous,'PREVIEW_REPLACED');
  END IF;
  INSERT INTO skillarc_private.role_previews(actor,sign_in,credential,selected_role,organization_id,institution_id,target)
    VALUES(p_actor,p_session,p_credential,selected,owner_id,campus,person) RETURNING * INTO next_view;
  PERFORM skillarc_private.preview_event(next_view,'PREVIEW_STARTED');
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION public.begin_role_preview(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_role_preview(uuid,text,text,jsonb) TO service_role;

CREATE FUNCTION public.end_role_preview(p_actor uuid,p_session text,p_credential text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  previous skillarc_private.role_previews%ROWTYPE;
BEGIN
  PERFORM FROM public.users WHERE id=p_actor AND is_active AND role='SUPER_ADMIN' FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  DELETE FROM skillarc_private.role_previews WHERE actor=p_actor AND sign_in=p_session
    AND credential=p_credential RETURNING * INTO previous;
  IF FOUND THEN PERFORM skillarc_private.preview_event(previous,'PREVIEW_ENDED'); END IF;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION public.end_role_preview(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.end_role_preview(uuid,text,text) TO service_role;

CREATE FUNCTION public.read_role_preview(p_actor uuid,p_session text,p_credential text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT jsonb_build_object(
    'role',p.selected_role,'organization_id',p.organization_id,'institution_id',p.institution_id,
    'user_id',p.target,'department_id',u.department_id,
    'organization',o.name,'institution',i.name,'org_type',o.org_type,'expires_at',p.expires_at,
    'name',CASE WHEN position('@' IN u.name)=0 THEN u.name END,
    'campuses',CASE WHEN p.selected_role='ORG_ADMIN' THEN coalesce(
        (SELECT jsonb_agg(owned.name ORDER BY owned.name,owned.id) FROM public.institutions owned
          WHERE owned.organization_id=p.organization_id),'[]'::jsonb)
      ELSE '[]'::jsonb END,
    'is_timetable_builder',EXISTS(SELECT FROM public.user_permissions a JOIN public.permissions b ON b.id=a.permission_id
      WHERE a.user_id=u.id AND b.name='timetable_builder') AND p.selected_role IN ('FACULTY','HOD','PROGRAM_HEAD'))
  FROM skillarc_private.role_previews p
  JOIN public.users actor ON actor.id=p.actor AND actor.is_active AND actor.role='SUPER_ADMIN'
  JOIN public.organizations o ON o.id=p.organization_id
  LEFT JOIN public.institutions i ON i.id=p.institution_id AND i.organization_id=p.organization_id
  LEFT JOIN public.users u ON u.id=p.target AND u.is_active AND u.role=p.selected_role
    AND u.organization_id=p.organization_id AND u.institution_id IS NOT DISTINCT FROM p.institution_id
  WHERE p.actor=p_actor AND p.sign_in=p_session AND p.credential=p_credential AND p.expires_at>statement_timestamp()
    AND (p.target IS NULL OR u.id IS NOT NULL) AND (p.institution_id IS NULL OR i.id IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION public.read_role_preview(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.read_role_preview(uuid,text,text) TO service_role;
