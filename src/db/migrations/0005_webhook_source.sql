-- `source` marks who owns a webhook endpoint: the definition tree owns
-- `DEFINITION` rows and replaces them on apply, while `UI`/`API` rows are
-- operator-owned and must survive an apply untouched.
--
-- This is a separate migration, not an edit to 0004: `migrate()` records only
-- the filename, so a database created before this column existed has
-- `0004_intake.sql` marked applied and would never run the altered file.
alter table webhook_endpoints
  add column source text not null default 'UI' check (source in ('UI','DEFINITION','API'));
