-- Conversation APIs verify current role, actor and campus before using the
-- service client. There is no supported direct browser persistence API.
REVOKE ALL ON public.assistant_threads, public.assistant_messages, public.assistant_message_sources,
  public.assistant_tool_runs, public.assistant_feedback FROM PUBLIC,anon,authenticated;
