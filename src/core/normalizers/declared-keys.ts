/**
 * Filter keys each (provider, event) accepts, mirroring
 * schemas/warp/v1alpha1/automation.schema.json.
 *
 * Generated from that schema; tests/unit/normalizer-contract.test.ts
 * fails if this table drifts from it. A normalizer may emit only these
 * keys: anything else can never be matched, and a missing key makes an
 * automation silently never fire.
 */
export const DECLARED_FILTER_KEYS: Record<string, Record<string, readonly string[]>> = {
  azure_devops: {
    "pull_request_closed": ["base_branches", "repos", "source_repos"],
    "pull_request_commented": ["base_branches", "repos", "source_repos"],
    "pull_request_created": ["base_branches", "repos", "source_repos"],
    "pull_request_mentioned": ["mentioned", "repos"],
    "pull_request_merged": ["base_branches", "repos", "source_repos"],
    "pull_request_updated": ["base_branches", "repos", "source_repos"],
    "push": ["branches", "repos"],
    "work_item_assigned": ["assignees", "authors", "labels", "work_item_types"],
    "work_item_created": ["assignees", "authors", "labels", "work_item_types"],
    "work_item_labeled": ["assignees", "authors", "labels", "work_item_types"],
    "work_item_mentioned": ["mentioned"],
  },
  factory: {
    "work_item_stage_changed": ["stages"],
  },
  github: {
    "check_run_rerequested": ["repos", "skip_bots"],
    "check_suite_completed": ["authors", "branches", "conclusions", "labels", "repos", "skip_bots"],
    "check_suite_rerequested": ["repos", "skip_bots"],
    "commit_status": ["contexts", "repos", "skip_bots", "states"],
    "issue_assigned": ["assignees", "authors", "labels", "repos", "skip_bots"],
    "issue_commented": ["authors", "keywords", "labels", "repos", "skip_bots"],
    "issue_created": ["assignees", "authors", "keywords", "labels", "repos", "skip_bots"],
    "issue_labeled": ["assignees", "authors", "labels", "repos", "skip_bots"],
    "issue_mentioned": ["authors", "keywords", "labels", "mentioned", "repos", "skip_bots"],
    "pull_request_assigned": ["assignees", "authors", "labels", "repos", "skip_bots"],
    "pull_request_closed": ["assignees", "authors", "baseBranches", "base_branches", "labels", "paths", "prNumbers", "pr_numbers", "repos", "skip_bots"],
    "pull_request_commented": ["authors", "keywords", "labels", "repos", "skip_bots"],
    "pull_request_dequeued": ["assignees", "authors", "baseBranches", "base_branches", "labels", "paths", "prNumbers", "pr_numbers", "repos", "skip_bots"],
    "pull_request_enqueued": ["assignees", "authors", "baseBranches", "base_branches", "labels", "paths", "prNumbers", "pr_numbers", "repos", "skip_bots"],
    "pull_request_labeled": ["assignees", "authors", "baseBranches", "base_branches", "labels", "paths", "prNumbers", "pr_numbers", "repos", "skip_bots"],
    "pull_request_mentioned": ["authors", "keywords", "labels", "mentioned", "repos", "skip_bots"],
    "pull_request_merged": ["assignees", "authors", "baseBranches", "base_branches", "labels", "paths", "prNumbers", "pr_numbers", "repos", "skip_bots"],
    "pull_request_opened": ["assignees", "authors", "baseBranches", "base_branches", "keywords", "labels", "paths", "prNumbers", "pr_numbers", "repos", "skip_bots"],
    "pull_request_ready": ["assignees", "authors", "baseBranches", "base_branches", "keywords", "labels", "paths", "prNumbers", "pr_numbers", "repos", "skip_bots"],
    "pull_request_reopened": ["assignees", "authors", "baseBranches", "base_branches", "keywords", "labels", "paths", "prNumbers", "pr_numbers", "repos", "skip_bots"],
    "pull_request_review_requested": ["authors", "repos", "reviewer_teams", "reviewers", "skip_bots"],
    "pull_request_review_submitted": ["authors", "keywords", "labels", "mentioned", "repos", "review_states", "reviewers", "skip_bots"],
    "pull_request_synchronized": ["assignees", "authors", "baseBranches", "base_branches", "labels", "paths", "prNumbers", "pr_numbers", "repos", "skip_bots"],
    "push": ["branches", "paths", "repos", "skip_bots"],
    "workflow_run_completed": ["authors", "branches", "conclusions", "labels", "repos", "skip_bots", "workflows"],
  },
  gitlab: {
    "bot_mentioned": ["mentioned", "repos"],
    "merge_request": ["actions", "base_branches", "repos"],
    "push": ["branches", "repos"],
  },
  jira: {
    "agent_session_created": ["keywords", "labels", "project_keys"],
    "app_mentioned": ["keywords", "labels", "project_keys"],
    "issue_created": ["labels", "project_keys"],
    "issue_labeled": ["labels", "project_keys"],
    "status_changed": ["project_keys", "status_ids"],
  },
  linear: {
    "agent_session_created": ["creator_ids", "keywords", "labels", "project_ids", "projects", "team_ids", "teams"],
    "comment_created": ["creator_ids", "issue_ids", "issues", "labels", "mentioned_user_ids", "project_ids", "projects", "state_ids", "states", "team_ids", "teams"],
    "issue_assigned": ["assignee_ids", "creator_ids", "labels", "mentioned_user_ids", "project_ids", "projects", "state_ids", "states", "team_ids", "teams"],
    "issue_created": ["assignee_ids", "creator_ids", "labels", "mentioned_user_ids", "project_ids", "projects", "state_ids", "states", "team_ids", "teams"],
    "issue_labeled": ["assignee_ids", "creator_ids", "labels", "mentioned_user_ids", "project_ids", "projects", "state_ids", "states", "team_ids", "teams"],
    "issue_state_changed": ["assignee_ids", "creator_ids", "labels", "mentioned_user_ids", "project_ids", "projects", "state_ids", "states", "team_ids", "teams"],
  },
  schedule: {
    "cron_fired": ["schedule_ids"],
  },
  slack: {
    "app_mention": ["channel_ids", "channels", "keywords", "user_ids", "users"],
    "member_joined_channel": ["channel_ids", "channels", "user_ids", "users"],
    "message_dm": ["channel_ids", "channels", "keywords", "user_ids", "users"],
    "message_im": ["channel_ids", "channels", "keywords", "user_ids", "users"],
    "message_mpim": ["channel_ids", "channels", "keywords", "user_ids", "users"],
    "message_posted": ["channel_ids", "channels", "keywords", "user_ids", "users"],
    "reaction_added": ["channel_ids", "channels", "emojis", "itemUsers", "item_user_ids", "keywords", "user_ids", "users"],
  },
  teams: {
    "app_mention": ["channel_ids", "keywords", "team_ids", "user_ids"],
    "message_posted": ["channel_ids", "keywords", "team_ids", "user_ids"],
  },
  webhook: {
    "received": ["payload", "webhook_ids"],
  },
};
