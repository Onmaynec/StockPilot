\set ON_ERROR_STOP on
SELECT format(
  'SELECT %L || %L || count(*) || %L || md5(coalesce(string_agg((to_jsonb(t)-%L::text[])::text, E''\n'' ORDER BY (to_jsonb(t)-%L::text[])::text),'''')) FROM public.%I t;',
  tablename, '|', '|', excluded, excluded, tablename
)
FROM (
 SELECT tablename, CASE tablename
   WHEN 'products' THEN ARRAY['category_id','manufacturer_id','brand_id','weight_g','length_mm','width_mm','height_mm','min_stock','max_stock','pack_units','photo_data','mdm_revision']
   WHEN 'suppliers' THEN ARRAY['email','phone','address']
   WHEN 'customers' THEN ARRAY['contact','email','phone','address']
   WHEN 'zones' THEN ARRAY['type_id']
   WHEN 'bins' THEN ARRAY['type_id','capacity']
   ELSE ARRAY[]::text[] END AS excluded
 FROM pg_tables WHERE schemaname='public'
 AND tablename NOT IN ('rate_limit_counters','outbox_events','master_entries','product_aliases')
) tables ORDER BY tablename
\gexec
SELECT 'outbox_events|' || count(*) || '|' ||
  md5(coalesce(string_agg((to_jsonb(t)-'published_at')::text, E'\n' ORDER BY id),''))
FROM outbox_events t;
