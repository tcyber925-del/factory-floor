---
triggers:
  - provider: webhook
    event: received
    filter:
      webhook_ids: [sentry-alerts]
---
Open a work item for the incoming alert, note the affected endpoint, and page the on-call reviewer.
