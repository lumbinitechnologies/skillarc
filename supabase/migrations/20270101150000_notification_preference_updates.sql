-- Serialize an owner's preference edits, including creation of absent rows.
-- Only the service role may call this after the route authenticates the owner.
CREATE OR REPLACE FUNCTION public.save_notification_preferences(p_user_id uuid, p_changes jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE c jsonb; v_email boolean; v_push boolean; v_current boolean; v_role text;
BEGIN
  IF p_user_id IS NULL OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) NOT BETWEEN 1 AND 18 THEN
    RAISE EXCEPTION 'Invalid preference changes' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_changes) x
    WHERE jsonb_typeof(x) <> 'object' OR COALESCE(x->>'category', '') NOT IN ('due_date','grading_policy','course_content','files','announcements','grading','invitations','submissions','late_grading')
      OR COALESCE(x->>'channel', '') NOT IN ('email','push') OR jsonb_typeof(x->'enabled') IS DISTINCT FROM 'boolean'
      OR jsonb_typeof(x->'expected') IS DISTINCT FROM 'boolean')
    OR (SELECT count(*) <> count(DISTINCT (x->>'category', x->>'channel')) FROM jsonb_array_elements(p_changes) x) THEN
    RAISE EXCEPTION 'Invalid preference changes' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 10011));
  SELECT role INTO v_role FROM public.users WHERE id=p_user_id AND is_active FOR SHARE;
  IF NOT FOUND OR (v_role NOT IN ('FACULTY','HOD','PROGRAM_HEAD','INSTITUTION_ADMIN','SUPER_ADMIN','ORG_ADMIN')
    AND EXISTS (SELECT FROM jsonb_array_elements(p_changes) x
      WHERE x->>'category' IN ('submissions','late_grading'))) THEN
    RAISE insufficient_privilege;
  END IF;
  -- Validate every expected value before applying any change.
  FOR c IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    SELECT email_enabled, push_enabled INTO v_email, v_push FROM public.notification_preferences
      WHERE user_id = p_user_id AND category = c->>'category' FOR UPDATE;
    v_current := CASE c->>'channel' WHEN 'email' THEN COALESCE(v_email, true) ELSE COALESCE(v_push, true) END;
    IF v_current IS DISTINCT FROM (c->>'expected')::boolean THEN
      RAISE EXCEPTION 'Preferences changed' USING ERRCODE = '40001';
    END IF;
  END LOOP;
  FOR c IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    INSERT INTO public.notification_preferences(user_id, category, email_enabled, push_enabled, updated_at)
      VALUES (p_user_id, c->>'category', CASE WHEN c->>'channel' = 'email' THEN (c->>'enabled')::boolean ELSE true END,
        CASE WHEN c->>'channel' = 'push' THEN (c->>'enabled')::boolean ELSE true END, now())
    ON CONFLICT (user_id, category) DO UPDATE SET
      email_enabled = CASE WHEN c->>'channel' = 'email' THEN EXCLUDED.email_enabled ELSE notification_preferences.email_enabled END,
      push_enabled = CASE WHEN c->>'channel' = 'push' THEN EXCLUDED.push_enabled ELSE notification_preferences.push_enabled END,
      updated_at = now();
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.save_notification_preferences(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_notification_preferences(uuid, jsonb) TO service_role;
-- The website is the only supported writer. Every edit uses the same lock
-- and stale-value validation, including the first edit of an absent row.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.notification_preferences FROM PUBLIC, anon, authenticated;
