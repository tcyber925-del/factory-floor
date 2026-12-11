-- Actor provenance: seeded, demo, and test identities are not real people.
ALTER TABLE users ADD COLUMN is_synthetic integer NOT NULL DEFAULT 0;

-- Backfill the canonical demo IDs, users the seed itself audited, and legacy
-- demo fixtures that predate ULID ids. A real operator may legitimately use a
-- demo email; their id is a 30-character `usr_` ULID and must stay real. SQL
-- cannot run the ULID regex, so `length(id) != 30` is the migration's
-- approximation; `ensureUser` uses `isPrefixedUlid` for the exact check on the
-- next demo seed.
UPDATE users
SET is_synthetic = 1
WHERE id IN ('usr_ada', 'usr_lin', 'usr_sam', 'usr_vic')
   OR id IN (
     SELECT subject_id
     FROM audit_log
     WHERE action = 'seed.user.created' AND subject_type = 'user'
   )
   OR (
     email IN ('ada@acme.dev', 'lin@acme.dev', 'sam@acme.dev', 'vic@acme.dev')
     AND length(id) != 30
   );

-- Changing authorization state is audited like any other mutation. The rows
-- are written in this migration's transaction; only backfilled users are 1 at
-- this point because the column was just added. The IDs are deterministic, not
-- ULIDs, because SQL cannot generate a ULID; docs/agents/domain-invariants.md
-- and docs/agents/typescript-and-conventions.md record that exception.
INSERT INTO audit_log (id, actor_user_id, action, subject_type, subject_id, detail, created_at)
SELECT
  'aud_mig0012_' || id,
  NULL,
  'migration.0012.user.synthetic',
  'user',
  id,
  '{"migration":"0012_v1_users_is_synthetic.sql"}',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users
WHERE is_synthetic = 1;
