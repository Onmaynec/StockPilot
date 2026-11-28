\set ON_ERROR_STOP on
SELECT format(
  'SELECT %L || %L || count(*) || %L || md5(coalesce(string_agg(to_jsonb(t)::text, E''\n'' ORDER BY to_jsonb(t)::text),'''')) FROM public.%I t;',
  tablename, '|', '|', tablename
)
FROM pg_tables
WHERE schemaname='public' AND tablename NOT IN ('rate_limit_counters', 'outbox_events')
ORDER BY tablename
\gexec
SELECT 'outbox_events|' || count(*) || '|' ||
  md5(coalesce(string_agg((to_jsonb(t)-'published_at')::text, E'\n' ORDER BY id),''))
FROM outbox_events t;
