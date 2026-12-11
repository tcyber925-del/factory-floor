-- Actor provenance: seeded, demo, and test identities are not real people.
ALTER TABLE users ADD COLUMN is_synthetic integer NOT NULL DEFAULT 0;

-- Backfill the canonical demo IDs and users the seed itself audited. Some
-- databases were seeded before the seed wrote `seed.user.created` audit rows,
-- and those rows must still be marked synthetic on upgrade. Do not infer from
-- an email: a real account may legitimately use a demo address. A non-canonical
-- pre-audit demo row is upgraded by `ensureUser` on the next demo seed.
UPDATE users
SET is_synthetic = 1
WHERE id IN ('usr_ada', 'usr_lin', 'usr_sam', 'usr_vic')
   OR id IN (
     SELECT subject_id
     FROM audit_log
     WHERE action = 'seed.user.created' AND subject_type = 'user'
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
