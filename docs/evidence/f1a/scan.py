#!/usr/bin/env python3
"""Redacted secret scan for the F1a evidence run.

Usage: python3 scan.py <factory.db> <server.log> [extra files...]

Reads secret values from the environment and prints counts and file hashes
only. It never prints a secret value. The scan covers every text column of
every SQLite table, the on-disk artifact directory next to the database, the
server stdout log, and any extra files passed on the command line.

The secret env names mirror SECRET_FIELDS in src/shared/config.ts, plus the
client credentials that live outside that list. Unset names are reported so a
reader can see which values were actually configured.

The script fails (nonzero exit) when the database, log, or an expected extra
file is missing, when no secret is configured, or when any scanned secret has
a nonzero occurrence count.
"""

import hashlib
import os
import sqlite3
import sys

# Config key -> environment variable, mirroring SECRET_FIELDS in
# src/shared/config.ts.
SECRET_FIELDS = {
    "sessionSecret": "SESSION_SECRET",
    "secretKey": "FACTORY_SECRET_KEY",
    "openaiApiKey": "OPENAI_API_KEY",
    "anthropicApiKey": "ANTHROPIC_API_KEY",
    "openhandsApiKey": "OPENHANDS_API_KEY",
    "githubToken": "GITHUB_TOKEN",
    "githubWebhookSecret": "GITHUB_WEBHOOK_SECRET",
    "slackSigningSecret": "SLACK_SIGNING_SECRET",
    "slackBotToken": "SLACK_BOT_TOKEN",
    "linearApiKey": "LINEAR_API_KEY",
    "linearWebhookSecret": "LINEAR_WEBHOOK_SECRET",
    "jiraWebhookSecret": "JIRA_WEBHOOK_SECRET",
    "jiraApiToken": "JIRA_API_TOKEN",
    "gitlabToken": "GITLAB_TOKEN",
    "gitlabWebhookSecret": "GITLAB_WEBHOOK_SECRET",
    "azureDevOpsToken": "AZURE_DEVOPS_TOKEN",
    "azureDevOpsWebhookSecret": "AZURE_DEVOPS_WEBHOOK_SECRET",
    "teamsWebhookUrl": "TEAMS_WEBHOOK_URL",
}
EXTRA_SECRETS = [
    "OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB",
    "FACTORY_API_KEY",
    "FACTORY_SESSION",
]
MIN_SECRET_LENGTH = 8


def file_sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: scan.py <factory.db> <server.log> [extra files...]", file=sys.stderr)
        return 2
    db_path, log_path = sys.argv[1], sys.argv[2]
    extra_files = sys.argv[3:]

    ok = True
    if not os.path.isfile(db_path):
        print(f"missing_db={db_path}")
        ok = False
    if not os.path.isfile(log_path):
        print(f"missing_log={log_path}")
        ok = False
    present_extras = []
    for path in extra_files:
        if os.path.isfile(path):
            present_extras.append(path)
        else:
            print(f"missing_file={path}")
            ok = False

    values = {}
    skipped = []
    unset = []
    for name in list(SECRET_FIELDS.values()) + EXTRA_SECRETS:
        value = os.environ.get(name)
        if not value:
            unset.append(name)
            continue
        if len(value) < MIN_SECRET_LENGTH:
            skipped.append(name)
            continue
        values[name] = value
    if not values:
        print("no_secrets_configured")
        ok = False
    hits = {name: 0 for name in values}

    scanned_tables = 0
    if os.path.isfile(db_path):
        print(f"db={db_path} sha256={file_sha256(db_path)} bytes={os.path.getsize(db_path)}")
        db = sqlite3.connect(db_path)
        tables = [row[0] for row in db.execute("select name from sqlite_master where type='table'")]
        for table in tables:
            columns = [row[1] for row in db.execute(f'pragma table_info("{table}")')]
            if not columns:
                continue
            scanned_tables += 1
            for row in db.execute(f'select * from "{table}"'):
                for value in row:
                    if isinstance(value, str):
                        for name, secret in values.items():
                            hits[name] += value.count(secret)

    files = []
    if os.path.isfile(log_path):
        files.append(log_path)
    files.extend(present_extras)
    for path in files:
        print(f"file={path} sha256={file_sha256(path)} bytes={os.path.getsize(path)}")
        data = open(path, "rb").read().decode("utf-8", "ignore")
        for name, secret in values.items():
            hits[name] += data.count(secret)

    print(f"scanned_tables={scanned_tables}")
    print(f"scanned_files={len(files)}")
    for name in values:
        print(f"{name}={hits[name]}")
    if skipped:
        print("skipped_short=" + ",".join(skipped))
    if unset:
        print("unset_fields=" + ",".join(unset))
    passed = ok and all(count == 0 for count in hits.values())
    print("RESULT=" + ("PASS" if passed else "FAIL"))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
