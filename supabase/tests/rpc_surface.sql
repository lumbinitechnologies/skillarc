BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT plan(7);
SELECT ok(NOT EXISTS(SELECT FROM pg_extension WHERE extname = 'pg_graphql'), 'unused GraphQL disabled');
SELECT ok(NOT has_schema_privilege('anon','skillarc_rpc','usage'), 'no anonymous internal schema access');
SELECT ok(NOT has_schema_privilege('authenticated','skillarc_rpc','create'), 'no user-controlled implementations');
SELECT ok(NOT EXISTS (
  SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND prosecdef AND
    (has_function_privilege('authenticated',oid,'execute') OR has_function_privilege('anon',oid,'execute'))
), 'public definer functions inaccessible to API users');
SELECT is((SELECT count(*)::int FROM pg_proc WHERE pronamespace='skillarc_rpc'::regnamespace),48,'reviewed implementation count');
SELECT is((SELECT count(*)::int FROM pg_proc p JOIN pg_proc w
 ON w.proname=p.proname AND w.proargtypes=p.proargtypes
 WHERE p.pronamespace='skillarc_rpc'::regnamespace AND w.pronamespace='public'::regnamespace
 AND p.prosecdef AND NOT w.prosecdef AND p.provolatile=w.provolatile
 AND pg_get_function_result(p.oid)=pg_get_function_result(w.oid)
 AND pg_get_function_arguments(p.oid)=pg_get_function_arguments(w.oid)
 AND NOT has_function_privilege('anon',w.oid,'execute')
 AND NOT has_function_privilege('anon',p.oid,'execute')
 AND has_function_privilege('authenticated',w.oid,'execute')
 AND has_function_privilege('authenticated',p.oid,'execute')
 AND has_function_privilege('service_role',w.oid,'execute')=has_function_privilege('service_role',p.oid,'execute')
),48,'invoker entry points retain the RPC contract and service privileges');
SET LOCAL ROLE authenticated;
SELECT is(public.current_user_role()::text, NULL::text,'no identity grants no tenant role through the wrapper');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
