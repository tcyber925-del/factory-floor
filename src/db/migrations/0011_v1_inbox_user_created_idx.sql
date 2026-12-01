-- v1 inbox paging filters by user_id and orders by (created_at DESC, id DESC).
CREATE INDEX attention_user_created_idx ON attention_items (user_id, created_at DESC, id DESC);
