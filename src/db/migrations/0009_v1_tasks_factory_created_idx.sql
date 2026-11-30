-- v1 task paging filters by factory_id and orders by (created_at DESC, id DESC).
CREATE INDEX work_items_factory_created_idx ON work_items (factory_id, created_at DESC, id DESC);
