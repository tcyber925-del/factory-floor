-- Track whether first_review_at was stamped by the local DRAFT -> OPEN
-- transition that precedes forge publication. A later forge failure may clear
-- that provisional stamp, but must preserve a legitimate earlier review.
ALTER TABLE pull_requests ADD COLUMN first_review_provisional integer NOT NULL DEFAULT 0;
