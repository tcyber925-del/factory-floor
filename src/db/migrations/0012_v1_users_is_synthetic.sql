-- Actor provenance: seeded, demo, and test identities are not real people.
ALTER TABLE users ADD COLUMN is_synthetic integer NOT NULL DEFAULT 0;

-- A database seeded before this column existed still records each demo user in
-- the audit log. That is explicit seed provenance, so use it to mark them
-- synthetic rather than inferring from a name, an email, or a role.
UPDATE users
SET is_synthetic = 1
WHERE id IN (
  SELECT subject_id
  FROM audit_log
  WHERE action = 'seed.user.created' AND subject_type = 'user'
);
