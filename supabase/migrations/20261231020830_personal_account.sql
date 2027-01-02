-- Profile data, personal preferences and the current picture have separate
-- revisions. Serializing each change on the owner also orders edits made by
-- authorized directory and roster workflows outside the account page.
REVOKE UPDATE(profile_image_url) ON public.users FROM PUBLIC,anon,authenticated;
REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public.user_profile_details,public.user_account_settings
  FROM PUBLIC,anon,authenticated;

CREATE TABLE skillarc_private.account_versions (
  owner_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  profile integer NOT NULL DEFAULT 0,
  preferences integer NOT NULL DEFAULT 0,
  picture integer NOT NULL DEFAULT 0
);
CREATE TABLE skillarc_private.account_receipts (
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  operation uuid NOT NULL,
  category text NOT NULL CHECK (category IN ('profile','preferences','picture')),
  fingerprint bytea NOT NULL,
  revision integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(owner_id,operation)
);
ALTER TABLE skillarc_private.account_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE skillarc_private.account_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.account_versions,skillarc_private.account_receipts
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION skillarc_private.track_account_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  INSERT INTO skillarc_private.account_versions AS v(owner_id,profile)
    VALUES(NEW.id,1) ON CONFLICT(owner_id) DO UPDATE SET profile=v.profile+1;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.track_account_change() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER track_account_change AFTER UPDATE OF name,phone ON public.users
  FOR EACH ROW WHEN ((NEW.name,NEW.phone) IS DISTINCT FROM (OLD.name,OLD.phone))
  EXECUTE FUNCTION skillarc_private.track_account_change();

-- The existing product rule makes avatars public by address. Keep the
-- original upload and all identifiers out of the response. Only a newly
-- acknowledged, current WebP image has a public address.
CREATE TABLE skillarc_private.account_pictures (
  owner_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  image_id uuid NOT NULL UNIQUE,
  content bytea NOT NULL CHECK(octet_length(content) BETWEEN 20 AND 524288
    AND substring(content FROM 1 FOR 4)=decode('52494646','hex')
    AND substring(content FROM 9 FOR 4)=decode('57454250','hex'))
);
ALTER TABLE skillarc_private.account_pictures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.account_pictures FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.read_account_picture(p_image uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT encode(p.content,'base64') FROM skillarc_private.account_pictures p
  JOIN public.users u ON u.id=p.owner_id AND u.is_active
    AND u.profile_image_url='/api/account/avatar?image='||p.image_id::text
  WHERE p.image_id=p_image
$$;
REVOKE ALL ON FUNCTION public.read_account_picture(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.read_account_picture(uuid) TO service_role;

-- An inactive identity must not retrieve extended account fields through
-- the direct API. Existing self-only policies remain in force.
CREATE POLICY own_active_profile ON public.user_profile_details AS RESTRICTIVE FOR SELECT TO authenticated
  USING (user_id=(SELECT auth.uid()) AND EXISTS(
    SELECT FROM public.users u WHERE u.id=(SELECT auth.uid()) AND u.is_active));
CREATE POLICY own_active_settings ON public.user_account_settings AS RESTRICTIVE FOR SELECT TO authenticated
  USING (user_id=(SELECT auth.uid()) AND EXISTS(
    SELECT FROM public.users u WHERE u.id=(SELECT auth.uid()) AND u.is_active));

-- Only the web server can supply the owner, after authentication. Do not
-- return Auth metadata, identity provider ids, phone or biography in settings.
CREATE FUNCTION public.read_account(p_actor uuid,p_kind text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT CASE p_kind
    WHEN 'profile' THEN jsonb_build_object(
      'id',u.id,'name',u.name,'email',u.email,'phone',u.phone,'role',u.role,
      'pronouns',coalesce(d.pronouns,''),'bio',coalesce(d.bio,''),
      'links',CASE WHEN jsonb_typeof(d.links)='array' THEN d.links ELSE '[]'::jsonb END,
      'revision',coalesce(v.profile,0),'picture_revision',coalesce(v.picture,0),
      'profile_image_url',u.profile_image_url,
      'previous_picture',u.profile_image_url IS NOT NULL AND pic.image_id IS NULL)
    WHEN 'preferences' THEN jsonb_build_object(
      'full_name',u.name,'email',u.email,'display_name',coalesce(a.display_name,u.name),
      'sortable_name',coalesce(a.sortable_name,''),'language',coalesce(a.language,'en-US'),
      'timezone',coalesce(a.timezone,'America/New_York'),'revision',coalesce(v.preferences,0))
    WHEN 'picture' THEN jsonb_build_object(
      'profile_image_url',u.profile_image_url,'picture_revision',coalesce(v.picture,0))
  END
  FROM public.users u
  LEFT JOIN skillarc_private.account_versions v ON v.owner_id=u.id
  LEFT JOIN public.user_account_settings a ON a.user_id=u.id
  LEFT JOIN public.user_profile_details d ON d.user_id=u.id
  LEFT JOIN skillarc_private.account_pictures pic ON pic.owner_id=u.id
  WHERE u.id=p_actor AND u.is_active
$$;
REVOKE ALL ON FUNCTION public.read_account(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.read_account(uuid,text) TO service_role;

CREATE FUNCTION public.save_account(p_actor uuid,p_kind text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor public.users%ROWTYPE;
  history skillarc_private.account_receipts%ROWTYPE;
  current_version integer;
  request_id uuid:=(p->>'request')::uuid;
  signature bytea:=sha256(convert_to(p::text,'UTF8'));
  changes jsonb:=p-ARRAY['request','revision'];
  link jsonb;
  picture_id uuid;
  picture_url text;
BEGIN
  SELECT * INTO actor FROM public.users WHERE id=p_actor AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF p IS NULL OR jsonb_typeof(p)<>'object' OR request_id IS NULL
    OR jsonb_typeof(p->'revision') IS DISTINCT FROM 'number' OR p->>'revision' !~ '^[0-9]{1,10}$'
    OR p_kind IS NULL OR p_kind NOT IN ('profile','preferences','picture') THEN
    RAISE invalid_parameter_value;
  END IF;
  INSERT INTO skillarc_private.account_versions(owner_id) VALUES(p_actor) ON CONFLICT DO NOTHING;
  SELECT CASE p_kind WHEN 'profile' THEN v.profile WHEN 'preferences' THEN v.preferences ELSE v.picture END
    INTO current_version FROM skillarc_private.account_versions v WHERE v.owner_id=p_actor;
  SELECT * INTO history FROM skillarc_private.account_receipts
    WHERE owner_id=p_actor AND operation=request_id;
  IF FOUND THEN
    IF history.fingerprint<>signature OR history.category<>p_kind OR history.revision<>current_version THEN
      RAISE EXCEPTION 'Account changed' USING ERRCODE='P4090';
    END IF;
    RETURN public.read_account(p_actor,p_kind);
  END IF;
  IF (p->>'revision')::bigint<>current_version THEN
    RAISE EXCEPTION 'Account changed' USING ERRCODE='P4090';
  END IF;

  IF p_kind='profile' THEN
    IF changes-ARRAY['name','phone','pronouns','bio','links']<>'{}'
      OR jsonb_typeof(p->'name') IS DISTINCT FROM 'string' OR length(btrim(p->>'name')) NOT BETWEEN 1 AND 120
      OR jsonb_typeof(p->'phone') IS NULL OR jsonb_typeof(p->'phone') NOT IN ('string','null')
      OR (p->>'phone' IS NOT NULL AND p->>'phone' !~ '^[+]?[0-9() .-]{3,32}$')
      OR jsonb_typeof(p->'pronouns') IS DISTINCT FROM 'string' OR length(p->>'pronouns')>50
      OR jsonb_typeof(p->'bio') IS DISTINCT FROM 'string' OR length(p->>'bio')>500
      OR jsonb_typeof(p->'links') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'links')>10
    THEN RAISE invalid_parameter_value; END IF;
    FOR link IN SELECT value FROM jsonb_array_elements(p->'links') LOOP
      IF jsonb_typeof(link)<>'object' OR link-ARRAY['label','url']<>'{}'
        OR jsonb_typeof(link->'label') IS DISTINCT FROM 'string'
        OR length(btrim(link->>'label')) NOT BETWEEN 1 AND 80
        OR jsonb_typeof(link->'url') IS DISTINCT FROM 'string' OR length(link->>'url')>2048
        OR link->>'url' !~* '^https://[^/@?#[:space:]]+([/?#][^[:space:]]*)?$'
      THEN RAISE invalid_parameter_value; END IF;
    END LOOP;
    UPDATE public.users SET name=btrim(p->>'name'),phone=p->>'phone',updated_at=clock_timestamp()
      WHERE id=p_actor;
    INSERT INTO public.user_profile_details(user_id,pronouns,bio,links,updated_at)
      VALUES(p_actor,p->>'pronouns',p->>'bio',p->'links',clock_timestamp())
      ON CONFLICT(user_id) DO UPDATE SET pronouns=excluded.pronouns,bio=excluded.bio,
        links=excluded.links,updated_at=excluded.updated_at;
    -- A simultaneous name and details edit is one revision. The trigger
    -- has already bumped this value if the core account itself changed.
    UPDATE skillarc_private.account_versions SET profile=current_version+1 WHERE owner_id=p_actor;


  ELSIF p_kind='preferences' THEN
    IF changes-ARRAY['display_name','sortable_name','language','timezone']<>'{}'
      OR jsonb_typeof(p->'display_name') IS DISTINCT FROM 'string'
      OR length(btrim(p->>'display_name')) NOT BETWEEN 1 AND 120
      OR jsonb_typeof(p->'sortable_name') IS DISTINCT FROM 'string' OR length(p->>'sortable_name')>120
      OR jsonb_typeof(p->'language') IS DISTINCT FROM 'string'
      OR p->>'language' NOT IN ('en-US','en-GB','hi-IN','es-ES','fr-FR')
      OR jsonb_typeof(p->'timezone') IS DISTINCT FROM 'string'
      OR NOT EXISTS(SELECT FROM pg_catalog.pg_timezone_names tz WHERE tz.name=p->>'timezone')
    THEN RAISE invalid_parameter_value; END IF;
    INSERT INTO public.user_account_settings(user_id,display_name,sortable_name,language,timezone,updated_at)
      VALUES(p_actor,btrim(p->>'display_name'),p->>'sortable_name',p->>'language',p->>'timezone',clock_timestamp())
      ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,sortable_name=excluded.sortable_name,
        language=excluded.language,timezone=excluded.timezone,updated_at=excluded.updated_at;
    UPDATE skillarc_private.account_versions SET preferences=current_version+1 WHERE owner_id=p_actor;
  ELSE
    IF changes='{"remove":true}' THEN
      DELETE FROM skillarc_private.account_pictures WHERE owner_id=p_actor;
    ELSIF changes-'content'='{"acknowledge_public":true}' AND jsonb_typeof(p->'content')='string'
      AND length(p->>'content') BETWEEN 28 AND 699052 THEN
      picture_id:=gen_random_uuid();
      picture_url:='/api/account/avatar?image='||picture_id::text;
      INSERT INTO skillarc_private.account_pictures(owner_id,image_id,content)
        VALUES(p_actor,picture_id,decode(p->>'content','base64'))
        ON CONFLICT(owner_id) DO UPDATE SET image_id=excluded.image_id,content=excluded.content;
    ELSE
      RAISE invalid_parameter_value;
    END IF;
    UPDATE public.users SET profile_image_url=picture_url,updated_at=clock_timestamp() WHERE id=p_actor;
    UPDATE skillarc_private.account_versions SET picture=current_version+1 WHERE owner_id=p_actor;
  END IF;
  INSERT INTO skillarc_private.account_receipts(owner_id,operation,category,fingerprint,revision)
    VALUES(p_actor,request_id,p_kind,signature,current_version+1);
  RETURN public.read_account(p_actor,p_kind);
END
$$;
REVOKE ALL ON FUNCTION public.save_account(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_account(uuid,text,jsonb) TO service_role;
