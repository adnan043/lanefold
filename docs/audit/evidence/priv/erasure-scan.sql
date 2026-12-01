-- Leftover scan for one person: every integer column whose name says it holds a user id, and every text/jsonb column
-- containing the person's email or name. psql -v uid=59 -v email="'x@audit.example.com'" -v name="'Priv del 1'"
\set QUIET on
CREATE TEMP TABLE _hits(t text, c text, n bigint);
DO $$
DECLARE r record; n bigint;
  uid int := current_setting('my.uid')::int; em text := current_setting('my.email'); nm text := current_setting('my.name');
BEGIN
  FOR r IN SELECT table_name t, column_name c, data_type dt FROM information_schema.columns
           WHERE table_schema='public' AND table_name NOT LIKE '\_%'
             AND ((data_type IN ('integer','bigint') AND column_name ~ '(user_id|actor|author|sender|created_by|uploaded_by|_by$|assignee|inbox_of|owner_user)')
               OR data_type IN ('character varying','text','jsonb','ARRAY'))
  LOOP
    IF r.dt IN ('integer','bigint') THEN
      EXECUTE format('SELECT count(*) FROM %I WHERE %I = $1', r.t, r.c) INTO n USING uid;
    ELSIF r.dt = 'ARRAY' THEN CONTINUE;
    ELSE
      EXECUTE format('SELECT count(*) FROM %I WHERE %I::text ILIKE $1 OR %I::text ILIKE $2', r.t, r.c, r.c) INTO n USING '%'||em||'%', '%'||nm||'%';
    END IF;
    IF n > 0 THEN INSERT INTO _hits VALUES (r.t, r.c, n); END IF;
  END LOOP;
  -- audit_events.meta / activity.meta / notifications carry user ids inside jsonb
  INSERT INTO _hits SELECT 'audit_events', 'meta/target mentions uid', count(*) FROM audit_events WHERE (target_type='user' AND target_id=uid::text) OR meta::text ~ ('"userId": ?'||uid||'[,}]') HAVING count(*)>0;
  INSERT INTO _hits SELECT 'activity', 'meta mentions uid', count(*) FROM activity WHERE meta::text ~ ('"userId": ?'||uid||'[,}]') HAVING count(*)>0;
  INSERT INTO _hits SELECT 'digests', 'user_id (no FK)', count(*) FROM digests WHERE user_id=uid HAVING count(*)>0;
END $$;
SELECT t||'.'||c||' = '||n FROM _hits ORDER BY 1;
