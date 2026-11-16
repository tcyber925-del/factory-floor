---
description: Reviews the diff adversarially before it reaches a human.
agentType: REVIEW
model: claude-4.5-sonnet
runner: linux-standard
secrets:
  - GITHUB_TOKEN
---
# Review

Compare the diff with the work item and the repository conventions. Call out correctness, security, and test gaps, and label each finding blocking or advisory. Do not merge the change.
