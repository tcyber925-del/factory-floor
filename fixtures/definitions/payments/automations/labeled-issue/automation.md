---
triggers:
  - provider: github
    event: issue_labeled
    filter:
      labels: [factory]
---
Triage the labeled issue, record what the change would touch, and open a work item for it.
