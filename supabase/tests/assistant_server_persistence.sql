BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT plan(15);
SELECT ok(NOT has_table_privilege('authenticated','public.'||name,'SELECT,INSERT,UPDATE,DELETE'),
  'signed-in user must use scoped server API for '||name) FROM (VALUES ('assistant_threads'),('assistant_messages'),
  ('assistant_message_sources'),('assistant_tool_runs'),('assistant_feedback')) tables(name);
SELECT ok(NOT has_table_privilege('anon','public.'||name,'SELECT,INSERT,UPDATE,DELETE'),
  'guest has no direct grants for '||name) FROM (VALUES ('assistant_threads'),('assistant_messages'),
  ('assistant_message_sources'),('assistant_tool_runs'),('assistant_feedback')) tables(name);
SELECT ok(has_table_privilege('service_role','public.'||name,'SELECT') AND has_table_privilege('service_role','public.'||name,'INSERT'),
  'existing scoped service path can persist '||name) FROM (VALUES ('assistant_threads'),('assistant_messages'),
  ('assistant_message_sources'),('assistant_tool_runs'),('assistant_feedback')) tables(name);
SELECT * FROM finish();
ROLLBACK;
