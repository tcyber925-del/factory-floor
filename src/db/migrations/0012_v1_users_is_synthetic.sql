-- Actor provenance: seeded, demo, and test identities are not real people.
-- Existing rows default to 0 because they predate any seeded identity marker.
ALTER TABLE users ADD COLUMN is_synthetic integer NOT NULL DEFAULT 0;
