-- Register auth.workos_pending.link_account (added in 0218_workos_auth.sql) in auth.life_columns
-- so account merges/purges cleanly end pending WorkOS link flows and auth.life_unlisted() is empty.

INSERT INTO auth.life_columns (tbl, col, holds, on_merge, on_purge, export, omit, why) VALUES
  ('auth.workos_pending', 'link_account', 'account', 'end', 'delete', false, '{}', 'ephemeral WorkOS link state')
ON CONFLICT (tbl, col) DO NOTHING;
