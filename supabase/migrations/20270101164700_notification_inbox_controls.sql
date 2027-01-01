-- Reservations are durable per account and cannot be claimed by direct clients.
CREATE TABLE skillarc_private.notification_test_reservations (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  reserved_at timestamptz NOT NULL
);
REVOKE ALL ON skillarc_private.notification_test_reservations FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.reserve_notification_test(p_user uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  INSERT INTO skillarc_private.notification_test_reservations(user_id,reserved_at)
    VALUES(p_user,clock_timestamp())
    ON CONFLICT (user_id) DO UPDATE SET reserved_at=EXCLUDED.reserved_at
      WHERE skillarc_private.notification_test_reservations.reserved_at <= EXCLUDED.reserved_at - interval '1 minute';
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.reserve_notification_test(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_notification_test(uuid) TO service_role;
