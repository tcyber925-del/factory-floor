-- Remember that a DRAFT row was a draft before its stale forge link was
-- cleared. A retry then opens a draft PR instead of promoting it to OPEN.
ALTER TABLE pull_requests ADD COLUMN forge_draft_intent integer NOT NULL DEFAULT 0;
