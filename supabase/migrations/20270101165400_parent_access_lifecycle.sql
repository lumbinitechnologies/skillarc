-- Campus administrators may suspend a parent account without destroying its
-- identity or relationship history. A separate authorization is required for erasure.
CREATE FUNCTION public.set_parent_access(p_actor uuid,p_parent uuid,p_revision integer,p_active boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor public.users%ROWTYPE;
  account public.users%ROWTYPE;
  next_revision integer;
BEGIN
  SELECT u.* INTO actor FROM public.users u JOIN public.institutions i
    ON i.id=u.institution_id AND i.organization_id=u.organization_id
    WHERE u.id=p_actor AND u.role='INSTITUTION_ADMIN' AND u.is_active IS TRUE FOR UPDATE OF u;
  IF NOT FOUND OR p_active IS NULL OR p_revision IS NULL THEN RAISE insufficient_privilege; END IF;

  SELECT * INTO account FROM public.users
    WHERE id=p_parent AND role='PARENT' AND institution_id=actor.institution_id
      AND organization_id=actor.organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  IF account.is_active = p_active THEN
    RETURN jsonb_build_object('is_active',p_active,'membership_revision',account.membership_revision);
  END IF;
  IF account.membership_revision IS DISTINCT FROM p_revision THEN RAISE unique_violation; END IF;

  IF p_active AND NOT EXISTS (
    SELECT FROM auth.users identity
    WHERE identity.id=account.id AND lower(btrim(identity.email))=lower(btrim(account.email))
  ) THEN
    RAISE check_violation USING MESSAGE='Parent identity needs review before access can be restored';
  END IF;

  UPDATE public.users SET is_active=p_active,membership_revision=membership_revision+1,
    updated_at=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=account.id
    RETURNING membership_revision INTO next_revision;
  INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata,created_at)
    VALUES(actor.id,CASE WHEN p_active THEN 'parent_access_restored' ELSE 'parent_access_suspended' END,
      'user',account.id,jsonb_build_object('institution_id',actor.institution_id,
        'previous_active',account.is_active,'previous_revision',p_revision),clock_timestamp());
  RETURN jsonb_build_object('is_active',p_active,'membership_revision',next_revision);
END $$;
REVOKE ALL ON FUNCTION public.set_parent_access(uuid,uuid,integer,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_parent_access(uuid,uuid,integer,boolean) TO service_role;
