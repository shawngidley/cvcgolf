-- READ-ONLY. Run in the Supabase SQL Editor BEFORE step 1 and save the result
-- (Export -> CSV or copy the JSON) somewhere OUTSIDE this repo. It records your
-- real policies, grants and columns so you can see exactly what changed.
-- Returns one row with one JSON cell.
select jsonb_pretty(jsonb_build_object(
  'taken_at', now(),
  'policies', (select coalesce(jsonb_agg(to_jsonb(p) order by p.tablename, p.policyname), '[]')
               from (select tablename, policyname, roles, cmd, qual, with_check
                     from pg_policies where schemaname = 'public') p),
  'rls_enabled', (select coalesce(jsonb_object_agg(c.relname, c.relrowsecurity), '{}')
                  from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relkind = 'r'),
  'table_grants', (select coalesce(jsonb_agg(to_jsonb(g) order by g.table_name, g.grantee, g.privilege_type), '[]')
                   from (select table_name, grantee, privilege_type
                         from information_schema.role_table_grants
                         where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role')) g),
  'columns', (select coalesce(jsonb_agg(to_jsonb(c) order by c.table_name, c.ordinal_position), '[]')
              from (select table_name, column_name, data_type, is_nullable, ordinal_position
                    from information_schema.columns where table_schema = 'public') c),
  'functions', (select coalesce(jsonb_agg(p.oid::regprocedure::text), '[]')
                from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public')
)) as snapshot;
