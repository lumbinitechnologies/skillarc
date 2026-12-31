-- The activity panels need identifiers and timestamps, never an arbitrary
-- metadata object. Preserve scoped summaries while keeping staff notes private.
REVOKE SELECT ON public.audit_logs FROM PUBLIC,anon,authenticated;
GRANT SELECT (id,user_id,action,entity_type,entity_id,created_at) ON public.audit_logs TO authenticated;
CREATE POLICY active_activity_summary ON public.audit_logs AS RESTRICTIVE FOR SELECT TO authenticated
  USING ((SELECT public.current_user_role()) IS NOT NULL);
-- Reporting preferences are descriptive. These fields cannot change Auth,
-- institution clocks, admission policy, service entitlements or delivery.
CREATE TABLE skillarc_private.report_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  report_name text NOT NULL DEFAULT 'SkillArc',
  support_address text NOT NULL DEFAULT '',
  reporting_zone text NOT NULL DEFAULT 'Asia/Kolkata',
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0)
);
INSERT INTO skillarc_private.report_settings DEFAULT VALUES;
CREATE TABLE skillarc_private.report_changes (
  actor uuid NOT NULL,
  request_id uuid NOT NULL,
  payload jsonb NOT NULL,
  receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor,request_id)
);
ALTER TABLE skillarc_private.report_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE skillarc_private.report_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.report_settings,skillarc_private.report_changes FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION skillarc_private.report_preferences()
RETURNS jsonb LANGUAGE sql STABLE SET search_path=''
AS $$
  SELECT jsonb_build_object('name',report_name,'support',support_address,'zone',reporting_zone,'revision',revision)
  FROM skillarc_private.report_settings WHERE singleton
$$;
REVOKE ALL ON FUNCTION skillarc_private.report_preferences() FROM PUBLIC,anon,authenticated,service_role;

-- Capture role and explicit event scope at the time of future writes. Do not
-- backfill a historical role from a person's current account or expose arbitrary
-- audit metadata. A missing organization on a historic event stays unknown.
CREATE TABLE skillarc_private.activity_context (
  event_id uuid PRIMARY KEY REFERENCES public.audit_logs(id) ON DELETE CASCADE,
  actor_role text,
  organization_id uuid,
  institution_id uuid
);
ALTER TABLE skillarc_private.activity_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.activity_context FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION skillarc_private.activity_uuid(raw text)
RETURNS uuid LANGUAGE sql IMMUTABLE STRICT SET search_path=''
AS $$
  SELECT CASE WHEN raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN raw::uuid END
$$;
REVOKE ALL ON FUNCTION skillarc_private.activity_uuid(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION skillarc_private.capture_activity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  campus uuid:=CASE WHEN NEW.entity_type='INSTITUTION' THEN NEW.entity_id
    ELSE skillarc_private.activity_uuid(NEW.metadata->>'institution_id') END;
  org uuid:=CASE WHEN NEW.entity_type='ORGANIZATION' THEN NEW.entity_id
    ELSE skillarc_private.activity_uuid(NEW.metadata->>'organization_id') END;
  campus_org uuid;
BEGIN
  SELECT organization_id INTO campus_org FROM public.institutions WHERE id=campus;
  IF campus IS NOT NULL AND org IS NOT NULL AND campus_org IS DISTINCT FROM org THEN
    campus:=NULL;
    org:=NULL;
  END IF;
  INSERT INTO skillarc_private.activity_context(event_id,actor_role,organization_id,institution_id)
    VALUES(NEW.id,(SELECT role FROM public.users WHERE id=NEW.user_id),coalesce(org,campus_org),campus);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.capture_activity() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER snapshot_activity AFTER INSERT ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.capture_activity();
CREATE INDEX IF NOT EXISTS audit_logs_time_order ON public.audit_logs(created_at DESC,id DESC);
CREATE INDEX activity_context_scope ON skillarc_private.activity_context(organization_id,institution_id);

CREATE FUNCTION skillarc_private.report_activity(
  p_from timestamp, p_until timestamp, p_org uuid, p_site uuid, p_filter jsonb, p_limit integer, p_offset integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path=''
AS $$
  WITH entries AS (
    SELECT l.id,l.created_at AT TIME ZONE 'UTC' AS "at",l.action,l.entity_type AS entity,l.entity_id AS target,
      l.user_id AS actor,CASE WHEN position('@' IN u.name)=0 THEN u.name END AS "actorName",ctx.actor_role AS role,
      CASE WHEN ctx.event_id IS NULL THEN CASE WHEN l.entity_type='ORGANIZATION' THEN l.entity_id
        ELSE skillarc_private.activity_uuid(l.metadata->>'organization_id') END ELSE ctx.organization_id END AS organization,
      CASE WHEN ctx.event_id IS NULL THEN CASE WHEN l.entity_type='INSTITUTION' THEN l.entity_id
        ELSE skillarc_private.activity_uuid(l.metadata->>'institution_id') END ELSE ctx.institution_id END AS campus,
      CASE WHEN l.metadata->>'status' IN ('success','failed','warning') THEN l.metadata->>'status' ELSE 'recorded' END AS status
    FROM public.audit_logs l
    LEFT JOIN skillarc_private.activity_context ctx ON ctx.event_id=l.id
    LEFT JOIN public.users u ON u.id=l.user_id
    WHERE l.created_at>=p_from AND l.created_at<p_until
  ), filtered AS MATERIALIZED (
    SELECT e.* FROM entries e
    WHERE (p_org IS NULL OR e.organization=p_org)
      AND (p_site IS NULL OR e.campus=p_site)
      AND (p_filter->>'role' IS NULL OR e.role=p_filter->>'role')
      AND (p_filter->>'entity' IS NULL OR e.entity=p_filter->>'entity')
      AND (p_filter->>'status' IS NULL OR e.status=p_filter->>'status')
      AND (p_filter->>'search' IS NULL OR strpos(lower(concat_ws(' ',replace(e.action,'_',' '),e.action,
        e."actorName",e.actor,e.target,e.id)),lower(p_filter->>'search'))>0)
  )
  SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),
    'rows',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r."at" DESC,r.id DESC)
      FROM (SELECT * FROM filtered ORDER BY "at" DESC,id DESC LIMIT p_limit OFFSET p_offset) r),'[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION skillarc_private.report_activity(timestamp,timestamp,uuid,uuid,jsonb,integer,integer)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.save_report_settings(p_actor uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  rid uuid:=(p->>'request')::uuid;
  v integer:=(p->>'revision')::integer;
  title text:=btrim(p->>'name');
  contact text:=btrim(p->>'support');
  zone text:=p->>'zone';
  previous skillarc_private.report_settings%ROWTYPE;
  prior skillarc_private.report_changes%ROWTYPE;
  result jsonb;
BEGIN
  PERFORM FROM public.users WHERE id=p_actor AND is_active AND role='SUPER_ADMIN' FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF p IS NULL OR jsonb_typeof(p)<>'object' OR p-ARRAY['request','name','zone','support','revision']<>'{}'
    OR rid IS NULL OR v IS NULL OR title IS NULL OR length(title) NOT BETWEEN 1 AND 100 OR title ~ '[[:cntrl:]]'
    OR contact IS NULL OR length(contact)>254 OR (contact<>'' AND contact !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')
    OR zone IS NULL OR zone NOT IN ('Asia/Kolkata','Australia/Sydney','UTC','Europe/London','America/New_York')
  THEN RAISE invalid_parameter_value; END IF;
  SELECT * INTO STRICT previous FROM skillarc_private.report_settings WHERE singleton FOR UPDATE;
  SELECT * INTO prior FROM skillarc_private.report_changes WHERE actor=p_actor AND request_id=rid;
  IF FOUND THEN
    IF prior.payload<>p THEN RAISE unique_violation; END IF;
    RETURN prior.receipt;
  END IF;
  IF v<>previous.revision THEN RAISE unique_violation; END IF;
  IF (previous.report_name,previous.support_address,previous.reporting_zone) IS DISTINCT FROM (title,contact,zone) THEN
    UPDATE skillarc_private.report_settings SET report_name=title,support_address=contact,
      reporting_zone=zone,revision=revision+1 WHERE singleton;
    INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata,created_at)
      VALUES(p_actor,'REPORT_SETTINGS_UPDATED','REPORT_SETTINGS',rid,jsonb_build_object('revision',v+1,
        'name_changed',previous.report_name<>title,'support_changed',previous.support_address<>contact,
        'zone_changed',previous.reporting_zone<>zone),clock_timestamp() AT TIME ZONE 'UTC');
  END IF;
  result:=jsonb_build_object('settings',skillarc_private.report_preferences());
  INSERT INTO skillarc_private.report_changes(actor,request_id,payload,receipt) VALUES(p_actor,rid,p,result);
  RETURN result;
END
$$;
REVOKE ALL ON FUNCTION public.save_report_settings(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_report_settings(uuid,jsonb) TO service_role;

-- All totals come from scoped rows, not a postgREST first page. The days
-- represent new records in the selected interval, not historic active counts.
CREATE FUNCTION skillarc_private.report_statistics(
  p_first date,p_last date,p_zone text,p_org uuid,p_site uuid
) RETURNS jsonb LANGUAGE sql STABLE SET search_path=''
AS $$
  WITH orgs AS MATERIALIZED (
    SELECT o.id,o.name,(o.created_at AT TIME ZONE 'UTC' AT TIME ZONE p_zone)::date AS added
    FROM public.organizations o WHERE p_org IS NULL OR o.id=p_org
  ), sites AS MATERIALIZED (
    SELECT i.id,i.organization_id AS org,(i.created_at AT TIME ZONE p_zone)::date AS added
    FROM public.institutions i JOIN orgs o ON i.organization_id=o.id
    WHERE p_site IS NULL OR i.id=p_site
  ), people AS MATERIALIZED (
    SELECT u.organization_id AS org,u.role,u.is_active,(u.created_at AT TIME ZONE 'UTC' AT TIME ZONE p_zone)::date AS added
    FROM public.users u
    WHERE (p_org IS NULL OR u.organization_id=p_org)
      AND (p_site IS NULL OR u.institution_id=p_site)
  ), group_roles AS (
    SELECT org,count(*) AS users,count(*) FILTER (WHERE role IN ('FACULTY','HOD','PROGRAM_HEAD')) AS faculty,
      count(*) FILTER (WHERE role='STUDENT') AS students FROM people GROUP BY org
  ), group_sites AS (
    SELECT org,count(*) AS campuses FROM sites GROUP BY org
  ), buckets AS (
    SELECT added AS day,1 AS users,0 AS organizations,0 AS campuses FROM people WHERE added BETWEEN p_first AND p_last
    UNION ALL SELECT added,0,1,0 FROM orgs WHERE added BETWEEN p_first AND p_last
    UNION ALL SELECT added,0,0,1 FROM sites WHERE added BETWEEN p_first AND p_last
  ), daily AS (
    SELECT day,sum(users) AS users,sum(organizations) AS organizations,sum(campuses) AS campuses
    FROM buckets GROUP BY day
  ), timeline AS (
    SELECT p_first+i AS day,coalesce(d.users,0) AS users,coalesce(d.organizations,0) AS organizations,
      coalesce(d.campuses,0) AS campuses
    FROM generate_series(0,p_last-p_first) i LEFT JOIN daily d ON d.day=p_first+i
  )
  SELECT jsonb_build_object(
    'current',(SELECT jsonb_build_object(
      'users',count(*),'organizations',(SELECT count(*) FROM orgs),'campuses',(SELECT count(*) FROM sites),
      'activeAdmins',count(*) FILTER (WHERE is_active AND role IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN')),
      'faculty',count(*) FILTER (WHERE role IN ('FACULTY','HOD','PROGRAM_HEAD')),
      'students',count(*) FILTER (WHERE role='STUDENT')) FROM people),
    'undated',jsonb_build_object('users',(SELECT count(*) FROM people WHERE added IS NULL),
      'organizations',(SELECT count(*) FROM orgs WHERE added IS NULL),'campuses',(SELECT count(*) FROM sites WHERE added IS NULL)),
    'added',(SELECT jsonb_build_object('users',sum(users),'organizations',sum(organizations),'campuses',sum(campuses)) FROM timeline),
    'days',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.day) FROM timeline t),
    'organizations',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id',o.id,'name',o.name,'users',coalesce(g.users,0),'campuses',coalesce(c.campuses,0),
        'faculty',coalesce(g.faculty,0),'students',coalesce(g.students,0)) ORDER BY o.name,o.id)
      FROM orgs o LEFT JOIN group_roles g ON g.org=o.id LEFT JOIN group_sites c ON c.org=o.id),'[]'::jsonb)
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.report_statistics(date,date,text,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_report(p_actor uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  mode text:=p->>'view';
  org uuid:=(p->>'organization')::uuid;
  campus uuid:=(p->>'campus')::uuid;
  zone text;
  first_day date;
  last_day date;
  period_days integer:=coalesce((p->>'days')::integer,30);
  page_number integer:=coalesce((p->>'page')::integer,1);
  start_at timestamp;
  until_at timestamp;
  report jsonb;
  activity jsonb;
BEGIN
  IF NOT EXISTS(SELECT FROM public.users WHERE id=p_actor AND is_active AND role='SUPER_ADMIN') THEN
    RAISE insufficient_privilege;
  END IF;
  IF mode IS NULL OR mode NOT IN ('settings','analytics','audit') THEN RAISE invalid_parameter_value; END IF;
  report:=jsonb_build_object('settings',skillarc_private.report_preferences());
  IF mode='settings' THEN RETURN report; END IF;
  zone:=report#>>'{settings,zone}';
  IF ((p->>'from' IS NULL)<>(p->>'to' IS NULL)) OR (p?'days' AND p?'from')
    OR period_days NOT IN (7,30,90) OR page_number NOT BETWEEN 1 AND 1000000 THEN RAISE invalid_parameter_value; END IF;
  last_day:=coalesce((p->>'to')::date,(statement_timestamp() AT TIME ZONE zone)::date);
  first_day:=coalesce((p->>'from')::date,last_day-(period_days-1));
  IF NOT isfinite(first_day) OR NOT isfinite(last_day) OR first_day>last_day
    OR last_day-first_day>=366 THEN RAISE invalid_parameter_value; END IF;
  IF org IS NOT NULL AND NOT EXISTS(SELECT FROM public.organizations WHERE id=org) THEN RAISE no_data_found; END IF;
  IF campus IS NOT NULL AND NOT EXISTS(SELECT FROM public.institutions WHERE id=campus AND organization_id=org)
    THEN RAISE no_data_found; END IF;
  -- Convert each local midnight independently. The interval may include a clock change.
  start_at:=first_day::timestamp AT TIME ZONE zone AT TIME ZONE 'UTC';
  until_at:=(last_day+1)::timestamp AT TIME ZONE zone AT TIME ZONE 'UTC';
  report:=report||jsonb_build_object(
    'period',jsonb_build_object('from',first_day,'to',last_day),
    'organizations',coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'name',o.name) ORDER BY o.name,o.id)
      FROM public.organizations o),'[]'::jsonb),
    'campuses',coalesce((SELECT jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'organization',i.organization_id)
      ORDER BY i.name,i.id) FROM public.institutions i),'[]'::jsonb));
  IF mode='audit' THEN
    activity:=skillarc_private.report_activity(start_at,until_at,org,campus,p,20,(page_number-1)*20);
    RETURN report||jsonb_build_object('audit',activity);
  END IF;
  activity:=skillarc_private.report_activity(start_at,until_at,org,campus,'{}',10,0);
  RETURN report||jsonb_build_object('analytics',
    skillarc_private.report_statistics(first_day,last_day,zone,org,campus)||jsonb_build_object('recent',activity->'rows'));
END
$$;
REVOKE ALL ON FUNCTION public.platform_report(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_report(uuid,jsonb) TO service_role;
