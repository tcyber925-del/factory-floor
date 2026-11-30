-- v1 run paging filters by factory_id and orders by (created_at DESC, id DESC).
CREATE INDEX runs_factory_created_idx ON runs (factory_id, created_at DESC, id DESC);
