-- v1 factory PR paging filters by factory_id and orders by created_at.
CREATE INDEX pull_requests_factory_created_idx ON pull_requests (factory_id, created_at DESC);
