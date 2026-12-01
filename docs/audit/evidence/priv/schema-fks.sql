select conrelid::regclass::text||'.'||a.attname||' ON DELETE '||confdeltype::text from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=any(c.conkey) where c.contype='f' and confrelid='users'::regclass order by 1;
select '---cols';
select table_name||'.'||column_name||' '||data_type from information_schema.columns where table_schema='public' and column_name ~ '(user|actor|author|sender|created_by|uploaded_by|owner|invit|request|decided|email|ip|agent|name|avatar|phone|_by)' order by 1;
select '---triggers';
select event_object_table||' '||trigger_name||' '||action_timing||' '||event_manipulation from information_schema.triggers where trigger_schema='public' order by 1;
select '---tables';
select string_agg(table_name, ' ' order by table_name) from information_schema.tables where table_schema='public';
