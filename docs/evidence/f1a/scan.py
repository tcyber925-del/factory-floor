#!/usr/bin/env python3
"""Redacted secret scan for the F1a evidence run.

Usage: python3 scan.py <factory.db> <server.log>

Reads secret values from the environment and prints counts only. It never
prints a secret value. The scan covers every text column of every SQLite
table, the on-disk artifact directory next to the database, and the server
stdout log.

The run used these environment variables: OPENHANDS_API_KEY, GITHUB_TOKEN,
OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB, SESSION_SECRET, FACTORY_SECRET_KEY.
FACTORY_API_KEY and FACTORY_SESSION were unset.
"""

import os
import sqlite3
import sys

SECRETS = [
    "OPENHANDS_API_KEY",
    "GITHUB_TOKEN",
    "OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB",
    "SESSION_SECRET",
    "FACTORY_SECRET_KEY",
    "FACTORY_API_KEY",
    "FACTORY_SESSION",
]


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: scan.py <factory.db> <server.log>", file=sys.stderr)
        return 2
    db_path, log_path = sys.argv[1], sys.argv[2]

    values = {name: os.environ.get(name) for name in SECRETS}
    values = {name: value for name, value in values.items() if value and len(value) >= 8}
    hits = {name: 0 for name in values}

    db = sqlite3.connect(db_path)
    tables = [row[0] for row in db.execute("select name from sqlite_master where type='table'")]
    scanned_tables = 0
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
    artifact_dir = os.path.join(os.path.dirname(db_path), "artifacts")
    if os.path.isdir(artifact_dir):
        for root, _, names in os.walk(artifact_dir):
            files.extend(os.path.join(root, name) for name in names)
    if os.path.exists(log_path):
        files.append(log_path)
    for path in files:
        data = open(path, "rb").read().decode("utf-8", "ignore")
        for name, secret in values.items():
            hits[name] += data.count(secret)

    print(f"scanned_tables={scanned_tables}")
    print(f"scanned_files={len(files)}")
    for name in values:
        print(f"{name}={hits[name]}")
    print("RESULT=" + ("PASS" if all(count == 0 for count in hits.values()) else "FAIL"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
