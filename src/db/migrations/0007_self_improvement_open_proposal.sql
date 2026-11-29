-- A group can have a new proposal after the previous one is merged or closed.
-- At most one proposal per group may be open at a time.
drop index self_improvement_proposals_group_idx;
create unique index self_improvement_proposals_group_idx
  on self_improvement_proposals (factory_id, group_key)
  where status = 'OPEN';
