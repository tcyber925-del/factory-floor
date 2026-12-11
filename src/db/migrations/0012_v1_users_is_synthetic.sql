-- Actor provenance: seeded, demo, and test identities are not real people.
ALTER TABLE users ADD COLUMN is_synthetic integer NOT NULL DEFAULT 0;

-- Backfill by the known demo IDs and emails first. Some databases were seeded
-- before the seed wrote `seed.user.created` audit rows, and a seed row that
-- predates audit logging must still be marked synthetic on upgrade. The audit
-- lookup covers a demo user whose row was seeded under a different identifier.
UPDATE users
SET is_synthetic = 1
WHERE id IN ('usr_ada', 'usr_lin', 'usr_sam', 'usr_vic')
   OR email IN ('ada@acme.dev', 'lin@acme.dev', 'sam@acme.dev', 'vic@acme.dev')
   OR id IN (
     SELECT subject_id
     FROM audit_log
     WHERE action = 'seed.user.created' AND subject_type = 'user'
   );

-- Changing authorization state is audited like any other mutation. The rows
-- are written in this migration's transaction; only backfilled users are 1 at
-- this point because the column was just added. The IDs are deterministic, not
-- ULIDs, because SQL cannot generate a ULID; docs/agents/domain-invariants.md
-- records that exception and the exact-email upgrade carve-out above.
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
