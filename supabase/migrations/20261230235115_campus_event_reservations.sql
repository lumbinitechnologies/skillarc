-- Existing events do not store reliable capacity. Keep prior bookings and
-- require an organizer to confirm scheduling details before a new reservation.
ALTER TABLE public.events
  ADD COLUMN booking_epoch bigint NOT NULL DEFAULT 0,
  ADD COLUMN revision integer NOT NULL DEFAULT 1,
  ADD COLUMN state text NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN','CLOSED','CANCELLED')),
  ADD COLUMN department_id uuid,
  ADD COLUMN capacity integer CHECK (capacity>0),
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN public_description text;
ALTER TABLE public.event_registrations
  ADD COLUMN withdrawn_at timestamptz,
  ADD COLUMN confirmed_at timestamptz;

-- Legacy duplicates remain historical data. Treat their distinct owners
-- as the bookings, and release all copies of the same reservation together.
CREATE UNIQUE INDEX event_confirmed_seat ON public.event_registrations(event_id,user_id)
  WHERE confirmed_at IS NOT NULL AND withdrawn_at IS NULL;
CREATE INDEX event_active_seats ON public.event_registrations(event_id,user_id)
  WHERE withdrawn_at IS NULL;
CREATE INDEX event_member_bookings ON public.event_registrations(user_id,event_id);
CREATE INDEX event_dates_by_campus ON public.events(institution_id,event_date);
CREATE TABLE skillarc_private.event_changes (
  actor uuid NOT NULL, request_id uuid NOT NULL,
  event_id uuid NOT NULL, institution_id uuid NOT NULL,
  arguments jsonb NOT NULL, result jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor,request_id)
);
CREATE TABLE skillarc_private.event_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL, institution_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('cover','gallery')),
  caption text NOT NULL CHECK (length(caption)<=150),
  path text NOT NULL UNIQUE, created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz, removed_by uuid
);
CREATE UNIQUE INDEX one_event_cover ON skillarc_private.event_photos(event_id)
  WHERE kind='cover' AND removed_at IS NULL;
CREATE INDEX event_active_gallery ON skillarc_private.event_photos(event_id,created_at)
  WHERE removed_at IS NULL;
ALTER TABLE skillarc_private.event_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE skillarc_private.event_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.event_changes,skillarc_private.event_photos
  FROM PUBLIC,anon,authenticated,service_role;

-- Management alone is not a personal campus affiliation. The creator must
-- still teach at this campus, and an administrator must still own the scope.
CREATE FUNCTION skillarc_private.event_access(
  p_actor uuid,p_campus uuid,p_scope text,p_creator uuid DEFAULT NULL
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users u JOIN public.institutions i ON i.id=p_campus
    WHERE u.id=p_actor AND u.is_active
      AND CASE u.role
        WHEN 'SUPER_ADMIN' THEN true
        WHEN 'ORG_ADMIN' THEN i.organization_id=u.organization_id
        WHEN 'STUDENT' THEN skillarc_private.active_campus_student(u.id,i.id)
        ELSE u.institution_id=i.id AND u.role IN ('PARENT','FACULTY','PROGRAM_HEAD','HOD','INSTITUTION_ADMIN')
      END
      AND CASE p_scope
        WHEN 'read' THEN true
        WHEN 'attend' THEN u.institution_id=i.id
        WHEN 'manage' THEN u.role IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN')
          OR (u.id=p_creator AND u.role IN ('FACULTY','HOD','PROGRAM_HEAD'))
        ELSE false
      END
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.event_access(uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.event_visible(p_campus uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT skillarc_private.event_access(auth.uid(),p_campus,'read')
$$;
CREATE FUNCTION skillarc_private.event_editor(p_campus uuid,p_creator uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT skillarc_private.event_access(auth.uid(),p_campus,'manage',p_creator)
$$;
REVOKE ALL ON FUNCTION skillarc_private.event_visible(uuid),skillarc_private.event_editor(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.event_visible(uuid),skillarc_private.event_editor(uuid,uuid) TO authenticated;

-- Preserve the existing scoped title edit contract. Version all writes,
-- including those made outside the website editor.
REVOKE ALL ON public.events,public.event_registrations FROM PUBLIC,anon,authenticated;
GRANT SELECT(id,institution_id,title,event_date,venue,state,capacity,revision),
  UPDATE(title) ON public.events TO authenticated;
GRANT SELECT(id,event_id,registered_at,withdrawn_at) ON public.event_registrations TO authenticated;
CREATE POLICY visible_events ON public.events AS RESTRICTIVE FOR SELECT TO authenticated
  USING (skillarc_private.event_visible(institution_id));
CREATE POLICY creator_event_edits ON public.events AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (skillarc_private.event_editor(institution_id,created_by))
  WITH CHECK (skillarc_private.event_editor(institution_id,created_by));
CREATE POLICY personal_bookings ON public.event_registrations AS RESTRICTIVE FOR SELECT TO authenticated
  USING (user_id=(SELECT auth.uid()) AND EXISTS (
    SELECT FROM public.events e WHERE e.id=event_id AND skillarc_private.event_visible(e.institution_id)
  ));

-- The website serves re-encoded images only after checking the corresponding
-- live event. This does not convert or relink any legacy public assets.
DROP POLICY IF EXISTS "Event images public read" ON storage.objects;
CREATE POLICY private_event_assets ON storage.objects AS RESTRICTIVE TO authenticated,anon
  USING (bucket_id<>'event-images') WITH CHECK (bucket_id<>'event-images');

CREATE FUNCTION skillarc_private.event_revision()
RETURNS trigger LANGUAGE plpgsql SET search_path=''
AS $$
BEGIN
  IF NEW.institution_id IS DISTINCT FROM OLD.institution_id OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'Event ownership cannot change' USING ERRCODE='42501';
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title AND (NEW.title !~ '[^[:space:]]' OR length(NEW.title)>180) THEN
    RAISE EXCEPTION 'Check event title' USING ERRCODE='23514';
  END IF;
  -- Updating the booking epoch also makes a competing writer on a fixed
  -- transaction snapshot retry, without invalidating unrelated form edits.
  IF NEW.booking_epoch=OLD.booking_epoch THEN NEW.revision:=OLD.revision+1; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.event_revision() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER event_version BEFORE UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.event_revision();

-- A wall time that occurs twice (or not at all) cannot identify a start.
-- Test the offsets before and after the transition, including half-hour shifts.
CREATE FUNCTION skillarc_private.event_instant(p_wall timestamp,p_zone text)
RETURNS timestamptz LANGUAGE sql STABLE STRICT SET search_path=''
AS $$
  WITH probes AS (
    SELECT stamp AT TIME ZONE p_zone AS candidate,stamp-p_wall AS delta
    FROM (VALUES(p_wall-interval '1 day'),(p_wall),(p_wall+interval '1 day')) dates(stamp)
  ), instants AS (
    SELECT DISTINCT candidate-delta AS instant FROM probes
    WHERE (candidate-delta) AT TIME ZONE p_zone = p_wall
  )
  SELECT CASE WHEN count(*)=1 THEN min(instant) END FROM instants
$$;
REVOKE ALL ON FUNCTION skillarc_private.event_instant(timestamp,text) FROM PUBLIC,anon,authenticated;

-- Old forms packed contact details into a JSON string. Only the public
-- description belongs on the board. Never overwrite the source on edit.
CREATE FUNCTION skillarc_private.event_text(p_body text)
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=''
AS $$
DECLARE parsed jsonb;
BEGIN
  IF p_body !~ '^[[:space:]]*[\[{]' THEN RETURN p_body; END IF;
  parsed:=p_body::jsonb;
  IF jsonb_typeof(parsed->'description')='string' THEN RETURN parsed->>'description'; END IF;
  RETURN '';
EXCEPTION WHEN data_exception THEN RETURN '';
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.event_text(text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.event_board(p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  WITH viewer AS MATERIALIZED (
    SELECT id,role,name FROM public.users WHERE id=auth.uid() AND is_active
  ), sites AS MATERIALIZED (
    SELECT i.id,i.name,i.academic_time_zone AS zone,
      skillarc_private.event_access(auth.uid(),i.id,'manage',auth.uid()) AS can_create,
      skillarc_private.event_access(auth.uid(),i.id,'attend') AS can_attend
    FROM public.institutions i WHERE skillarc_private.event_visible(i.id)
  ), activities AS (
    SELECT e.id,e.title,e.event_date,e.venue,e.revision,e.state,e.institution_id,
      coalesce(e.public_description,skillarc_private.event_text(e.description),'') AS description,
      e.tags,e.capacity,e.department_id,d.name AS department,i.name AS campus,i.zone,
      skillarc_private.event_editor(i.id,e.created_by) AS can_manage,
      i.can_attend,b.registered,b.ticket,
      CASE WHEN isfinite(e.event_date) THEN skillarc_private.event_instant(e.event_date,i.zone) END AS starts,
      coalesce((
        SELECT jsonb_agg(jsonb_build_object('kind',m.kind,'caption',m.caption,'id',m.id) ORDER BY m.created_at)
        FROM skillarc_private.event_photos m WHERE m.event_id=e.id AND m.institution_id=i.id AND m.removed_at IS NULL
      ),'[]') AS photos
    FROM public.events e JOIN sites i ON i.id=e.institution_id
    LEFT JOIN public.departments d ON d.id=e.department_id AND d.institution_id=i.id
    CROSS JOIN LATERAL (
      SELECT count(DISTINCT r.user_id) AS registered,
        (array_agg(r.id ORDER BY r.registered_at,r.id) FILTER (WHERE r.user_id=auth.uid()))[1] AS ticket
      FROM public.event_registrations r WHERE r.event_id=e.id AND r.withdrawn_at IS NULL
    ) b
    WHERE p_id IS NULL OR e.id=p_id
  ), cards AS (
    SELECT a.*,coalesce(a.starts>now(),false) AS future,
      coalesce(a.can_attend AND a.ticket IS NULL AND a.state='OPEN' AND a.starts>now()
        AND a.registered<a.capacity,false) AS can_register
    FROM activities a
  )
  SELECT jsonb_build_object(
    'role',v.role,'name',v.name,
    'campuses',coalesce((SELECT jsonb_agg(s ORDER BY s.name,s.id) FROM sites s),'[]'),
    'departments',coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'name',d.name,
      'institution_id',d.institution_id) ORDER BY d.name,d.id)
      FROM public.departments d JOIN sites s ON s.id=d.institution_id WHERE s.can_create),'[]'),
    'events',coalesce((SELECT jsonb_agg(c ORDER BY c.event_date,c.id) FROM cards c),'[]')
  ) FROM viewer v WHERE EXISTS(SELECT FROM sites)
$$;
REVOKE ALL ON FUNCTION public.event_board(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.event_board(uuid) TO authenticated;

CREATE FUNCTION public.event_roster(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE item public.events%ROWTYPE;
BEGIN
  SELECT * INTO item FROM public.events e WHERE e.id=p_id AND skillarc_private.event_visible(e.institution_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Event unavailable' USING ERRCODE='P0002'; END IF;
  IF NOT skillarc_private.event_editor(item.institution_id,item.created_by) THEN
    RAISE EXCEPTION 'Organizer required' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('participants',coalesce((
    SELECT jsonb_agg(jsonb_build_object('name',u.name,'registered_at',r.joined) ORDER BY r.joined,u.id)
    FROM (
      SELECT b.user_id,min(coalesce(b.confirmed_at,b.registered_at AT TIME ZONE 'UTC')) AS joined
      FROM public.event_registrations b WHERE b.event_id=p_id AND b.withdrawn_at IS NULL GROUP BY b.user_id
    ) r JOIN public.users u ON u.id=r.user_id AND u.institution_id=item.institution_id
  ),'[]'));
END
$$;
REVOKE ALL ON FUNCTION public.event_roster(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.event_roster(uuid) TO authenticated;

-- Edits operate on the already locked event. No request can move an event,
-- change the creator or lower capacity below actual reservations.
CREATE FUNCTION skillarc_private.event_details(p jsonb,p_campus uuid,p_zone text)
RETURNS uuid LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE
  target uuid:=(p->>'id')::uuid;
  seats integer:=(p->>'capacity')::integer;
  wall timestamp:=(p->>'event_date')::timestamp;
  dept uuid:=(p->>'department_id')::uuid;
  label text:=btrim(p->>'title');
  place text:=btrim(p->>'venue');
  body text:=coalesce(btrim(p->>'description'),'');
  categories text[];
BEGIN
  IF p_campus IS DISTINCT FROM (p->>'institution_id')::uuid THEN
    RAISE EXCEPTION 'Event ownership cannot change' USING ERRCODE='42501';
  END IF;
  IF p - ARRAY['action','id','request','version','institution_id','department_id','event_date',
      'title','description','capacity','tags','venue'] <> '{}'::jsonb
    OR jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR label !~ '[^[:space:]]' OR length(label)>180
    OR jsonb_typeof(p->'venue') IS DISTINCT FROM 'string' OR place !~ '[^[:space:]]' OR length(place)>180
    OR (p ? 'description' AND jsonb_typeof(p->'description')<>'string') OR length(body)>4000
    OR jsonb_typeof(p->'capacity') IS DISTINCT FROM 'number' OR seats<1
    OR jsonb_typeof(coalesce(p->'tags','[]'))<>'array'
    OR wall IS NULL OR NOT isfinite(wall) OR p->>'event_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$'
    OR (skillarc_private.event_instant(wall,p_zone)>clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'Check event details and local time' USING ERRCODE='23514';
  END IF;
  IF dept IS NOT NULL THEN
    PERFORM 1 FROM public.departments WHERE id=dept AND institution_id=p_campus FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Check department' USING ERRCODE='23514'; END IF;
  END IF;
  IF jsonb_array_length(p->'tags')>10 OR EXISTS(
    SELECT FROM jsonb_array_elements(p->'tags') t WHERE jsonb_typeof(t)<>'string'
      OR length(t#>>'{}')>40 OR (t#>>'{}') !~ '[^[:space:]]'
  ) THEN RAISE EXCEPTION 'Check tags' USING ERRCODE='23514'; END IF;
  categories:=ARRAY(SELECT btrim(v) FROM jsonb_array_elements_text(p->'tags') AS v);
  IF target IS NULL THEN
    INSERT INTO public.events(institution_id,title,venue,event_date,public_description,capacity,department_id,tags,created_by)
      VALUES(p_campus,label,place,wall,body,seats,dept,categories,auth.uid()) RETURNING id INTO target;
  ELSE
    IF seats<(SELECT count(DISTINCT user_id) FROM public.event_registrations
      WHERE event_id=target AND withdrawn_at IS NULL) THEN
      RAISE EXCEPTION 'Capacity below bookings' USING ERRCODE='23505';
    END IF;
    UPDATE public.events SET title=label,venue=place,event_date=wall,public_description=body,
      capacity=seats,department_id=dept,tags=categories WHERE id=target;
  END IF;
  RETURN target;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.event_details(jsonb,uuid,text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.event_booking(p jsonb,item public.events,p_zone text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE
  actor uuid:=auth.uid();
  ticket uuid;
BEGIN
  IF NOT skillarc_private.event_access(actor,item.institution_id,'attend') THEN
    RAISE EXCEPTION 'Campus membership required' USING ERRCODE='42501';
  END IF;
  IF p->>'action'='withdraw' THEN
    IF p-ARRAY['id','request','action','ticket']<>'{}'::jsonb THEN
      RAISE EXCEPTION 'Check reservation' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS(SELECT FROM public.event_registrations r WHERE r.event_id=item.id AND r.user_id=actor
      AND r.withdrawn_at IS NULL AND r.id=(p->>'ticket')::uuid) THEN
      RAISE EXCEPTION 'Check current reservation' USING ERRCODE='23505';
    END IF;
    UPDATE public.event_registrations SET withdrawn_at=clock_timestamp()
      WHERE event_id=item.id AND user_id=actor AND withdrawn_at IS NULL;
    RETURN jsonb_build_object('id',item.id,'withdrawn',true);
  END IF;
  IF p-ARRAY['id','request','action','version']<>'{}'::jsonb THEN
    RAISE EXCEPTION 'Check reservation' USING ERRCODE='23514';
  END IF;
  -- Executed in a fresh statement after acquiring the event row. A competing
  -- transaction must finish before the count is observed.
  IF item.state<>'OPEN' OR item.capacity IS NULL OR NOT coalesce(isfinite(item.event_date),false)
    OR (skillarc_private.event_instant(item.event_date,p_zone)>clock_timestamp()) IS NOT TRUE
    OR EXISTS(SELECT FROM public.event_registrations WHERE event_id=item.id AND user_id=actor AND withdrawn_at IS NULL)
    OR item.capacity<=(SELECT count(DISTINCT user_id) FROM public.event_registrations
      WHERE event_id=item.id AND withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'Seat unavailable' USING ERRCODE='23505';
  END IF;
  INSERT INTO public.event_registrations(event_id,user_id,registered_at,confirmed_at)
    VALUES(item.id,actor,clock_timestamp() AT TIME ZONE 'UTC',clock_timestamp()) RETURNING id INTO ticket;
  RETURN jsonb_build_object('id',item.id,'ticket',ticket);
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.event_booking(jsonb,public.events,text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.event_state(p jsonb,item public.events,p_zone text)
RETURNS void LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE next_state text;
BEGIN
  IF p-ARRAY['id','request','action','version']<>'{}'::jsonb THEN
    RAISE EXCEPTION 'Check request' USING ERRCODE='23514';
  END IF;
  next_state:=CASE
    WHEN p->>'action'='cancel' AND item.state<>'CANCELLED' THEN 'CANCELLED'
    WHEN p->>'action'='restore' AND item.state='CANCELLED' THEN 'CLOSED'
    WHEN p->>'action'='close' AND item.state='OPEN' THEN 'CLOSED'
    WHEN p->>'action'='open' AND item.state='CLOSED' AND item.capacity IS NOT NULL
      AND isfinite(item.event_date) AND skillarc_private.event_instant(item.event_date,p_zone)>clock_timestamp() THEN 'OPEN'
  END;
  IF next_state IS NULL THEN RAISE EXCEPTION 'Check current event' USING ERRCODE='23505'; END IF;
  UPDATE public.events SET state=next_state WHERE id=item.id;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.event_state(jsonb,public.events,text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.event_change(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid:=auth.uid();
  op text:=p->>'action';
  key_id uuid:=(p->>'request')::uuid;
  target uuid:=(p->>'id')::uuid;
  campus uuid;
  campus_zone text;
  item public.events%ROWTYPE;
  prior skillarc_private.event_changes%ROWTYPE;
  answer jsonb;
BEGIN
  PERFORM 1 FROM public.users u WHERE u.id=actor AND u.is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
  IF key_id IS NULL OR jsonb_typeof(p)<>'object' OR octet_length(p::text)>24000
    OR op IS NULL OR op NOT IN ('create','edit','open','close','cancel','restore','register','withdraw')
    OR (op='create' AND (p ? 'id' OR p ? 'version')) OR (op<>'create' AND target IS NULL) THEN
    RAISE EXCEPTION 'Check event request' USING ERRCODE='23514';
  END IF;
  SELECT * INTO prior FROM skillarc_private.event_changes c WHERE c.actor=auth.uid() AND c.request_id=key_id;
  IF FOUND THEN
    IF NOT EXISTS (SELECT FROM public.events e WHERE e.id=prior.event_id AND e.institution_id=prior.institution_id
        AND skillarc_private.event_access(actor,e.institution_id,
          CASE WHEN prior.arguments->>'action' IN ('register','withdraw') THEN 'attend' ELSE 'manage' END,e.created_by)) THEN
      RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501';
    END IF;
    IF prior.arguments IS DISTINCT FROM p-'request' THEN
      RAISE EXCEPTION 'Request changed' USING ERRCODE='23505';
    END IF;
    RETURN prior.result;
  END IF;

  IF op='create' THEN
    campus:=(p->>'institution_id')::uuid;
    IF NOT skillarc_private.event_editor(campus,actor) THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
  ELSE
    SELECT * INTO item FROM public.events e WHERE e.id=target AND skillarc_private.event_visible(e.institution_id) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown event' USING ERRCODE='P0002'; END IF;
    campus:=item.institution_id;
    IF op NOT IN ('register','withdraw') AND NOT skillarc_private.event_editor(campus,item.created_by) THEN
      RAISE EXCEPTION 'Organizer required' USING ERRCODE='42501';
    END IF;
    IF op<>'withdraw' AND item.revision IS DISTINCT FROM (p->>'version')::integer THEN
      RAISE EXCEPTION 'Stale event' USING ERRCODE='23505';
    END IF;
  END IF;
  SELECT i.academic_time_zone INTO campus_zone FROM public.institutions i WHERE i.id=campus FOR SHARE;
  IF NOT FOUND OR NOT skillarc_private.event_visible(campus) THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;

  IF op IN ('register','withdraw') THEN
    answer:=skillarc_private.event_booking(p,item,campus_zone);
    UPDATE public.events SET booking_epoch=booking_epoch+1 WHERE id=target;
  ELSE
    IF op IN ('create','edit') THEN
      IF item.state='CANCELLED' THEN RAISE EXCEPTION 'Cancelled' USING ERRCODE='23505'; END IF;
      target:=skillarc_private.event_details(p,campus,campus_zone);
    ELSE
      PERFORM skillarc_private.event_state(p,item,campus_zone);
    END IF;
    SELECT jsonb_build_object('id',e.id,'revision',e.revision,'state',e.state)
      INTO answer FROM public.events e WHERE e.id=target;
  END IF;
  INSERT INTO skillarc_private.event_changes(actor,request_id,event_id,institution_id,arguments,result)
    VALUES(actor,key_id,target,campus,p-'request',answer);
  RETURN answer;
END
$$;
REVOKE ALL ON FUNCTION public.event_change(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.event_change(jsonb) TO authenticated;

-- Only the re-encoding server handler can link an object. Confirm the caller's
-- current authority and event version again after storage returns.
CREATE FUNCTION public.set_event_media(
  p_actor uuid,p_event uuid,p_version integer,p_kind text,p_path text,p_caption text,p_photo uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE item public.events%ROWTYPE; photo uuid; version_after integer;
BEGIN
  PERFORM 1 FROM public.users WHERE id=p_actor AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
  SELECT * INTO item FROM public.events e WHERE e.id=p_event FOR UPDATE;
  IF NOT FOUND OR NOT skillarc_private.event_access(p_actor,item.institution_id,'read') THEN
    RAISE EXCEPTION 'Unknown event' USING ERRCODE='P0002';
  END IF;
  IF NOT skillarc_private.event_access(p_actor,item.institution_id,'manage',item.created_by) THEN
    RAISE EXCEPTION 'Organizer required' USING ERRCODE='42501';
  END IF;
  IF item.revision IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'Stale event' USING ERRCODE='40001'; END IF;
  IF p_photo IS NOT NULL THEN
    UPDATE skillarc_private.event_photos SET removed_at=clock_timestamp(),removed_by=p_actor
      WHERE id=p_photo AND event_id=item.id AND institution_id=item.institution_id AND removed_at IS NULL
      RETURNING id INTO photo;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown image' USING ERRCODE='P0002'; END IF;
  ELSE
    IF item.state='CANCELLED' OR p_kind IS NULL OR p_kind NOT IN ('cover','gallery')
      OR p_path IS NULL OR p_path !~ ('^verified/'||item.institution_id::text||'/'||p_event::text||'/[0-9a-f-]{36}[.]webp$')
      OR length(p_caption)>150 OR NOT EXISTS(
        SELECT FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id
        WHERE b.id='event-images' AND b.public=false AND o.name=p_path
      ) THEN RAISE EXCEPTION 'Check event photo' USING ERRCODE='23514';
    END IF;
    IF p_kind='cover' THEN
      UPDATE skillarc_private.event_photos SET removed_at=clock_timestamp(),removed_by=p_actor
        WHERE event_id=item.id AND kind='cover' AND removed_at IS NULL;
    END IF;
    INSERT INTO skillarc_private.event_photos(event_id,institution_id,kind,path,caption,created_by)
      VALUES(item.id,item.institution_id,p_kind,p_path,coalesce(p_caption,''),p_actor) RETURNING id INTO photo;
  END IF;
  UPDATE public.events SET revision=revision+1 WHERE id=item.id RETURNING revision INTO version_after;
  RETURN jsonb_build_object('id',photo,'revision',version_after);
END
$$;

CREATE FUNCTION public.event_media_path(p_actor uuid,p_event uuid,p_photo uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT m.path FROM skillarc_private.event_photos m JOIN public.events e
    ON e.id=m.event_id AND e.institution_id=m.institution_id
  WHERE m.id=p_photo AND e.id=p_event AND m.removed_at IS NULL
    AND skillarc_private.event_access(p_actor,e.institution_id,'read')
    AND EXISTS (SELECT FROM storage.buckets b WHERE b.id='event-images' AND b.public=false)
$$;
REVOKE ALL ON FUNCTION public.set_event_media(uuid,uuid,integer,text,text,text,uuid),
  public.event_media_path(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_event_media(uuid,uuid,integer,text,text,text,uuid),
  public.event_media_path(uuid,uuid,uuid) TO service_role;
