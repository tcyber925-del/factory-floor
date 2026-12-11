#!/usr/bin/env python3
"""Redacted secret scan for the F1a evidence run.

Usage: python3 scan.py <factory.db> <server.log> [extra files...]

Reads secret values from the environment and prints counts and file hashes
only. It never prints a secret value. The scan covers every text column of
every SQLite table (including inline artifacts), the on-disk artifact
directory next to the database, the server stdout log, and the extra files
passed on the command line.

The secret env names mirror SECRET_FIELDS in src/shared/config.ts, plus the
client credentials that live outside that list. The script verifies the mirror
against that file when it is present. The worker can also pass per-agent or
per-factory secrets from the `secrets` table; those are not environment values,
so the caller must state whether any were configured. For F1a the `secrets`
table had 0 rows.

The script fails (nonzero exit) when the database, log, or an expected extra
file is missing, when the DB has no rows, no scanned tables, or lacks
`audit_log`/`run_events`/`artifacts`, when `EXPECT_DB_SHA256`/`EXPECT_WAL_SHA256`/
`EXPECT_SHM_SHA256` is set and the corresponding DB/WAL/SHM hash differs, when a
DB file-backed artifact path is missing from disk or from the walked artifact
files, when the walked count is below the DB's file-backed count, when no secret
is configured, when a configured secret is too short to scan, when the
`SECRET_FIELDS` field names or their env-var mapping drift from
src/shared/config.ts, or when any scanned secret has a nonzero occurrence count.
"""

import hashlib
import os
import re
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


def config_secret_fields() -> list[str]:
    path = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        "..",
        "..",
        "..",
        "src",
        "shared",
        "config.ts",
    )
    if not os.path.isfile(path):
        return []
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    match = re.search(r"export const SECRET_FIELDS = \[(.*?)\] as const;", text, re.S)
    if not match:
        return []
    return re.findall(r"'([A-Za-z0-9]+)'", match.group(1))


def config_secret_env() -> dict[str, str]:
    path = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        "..",
        "..",
        "..",
        "src",
        "shared",
        "config.ts",
    )
    if not os.path.isfile(path):
        return {}
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    return dict(re.findall(r"(\w+): parsed\.([A-Z0-9_]+),", text))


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
    if not extra_files:
        print("no_extra_files")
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
    if skipped:
        # A configured secret that is too short is not scanned; treat it as a
        # failure rather than a silent pass.
        ok = False
    hits = {name: 0 for name in values}

    declared = config_secret_fields()
    mapping = config_secret_env()
    if declared:
        drift = sorted(set(declared) ^ set(SECRET_FIELDS))
        env_drift = sorted(
            f"{field}:{SECRET_FIELDS.get(field)}!={mapping.get(field)}"
            for field in declared
            if mapping.get(field) != SECRET_FIELDS.get(field)
        )
        if drift or env_drift:
            print("secret_fields_drift=" + ",".join(drift + env_drift))
            ok = False
        else:
            print("secret_fields_config=verified")
    else:
        print("secret_fields_config=absent")
        ok = False

    artifact_dir = os.path.join(os.path.dirname(db_path), "artifacts")
    artifact_files = []
    if os.path.isdir(artifact_dir):
        for root, _, names in os.walk(artifact_dir):
            artifact_files.extend(os.path.join(root, name) for name in names)
    else:
        print(f"artifact_dir_absent={artifact_dir}")

    scanned_tables = 0
    total_rows = 0
    file_paths = []
    if os.path.isfile(db_path):
        hashes = {}
        for suffix in ("", "-wal", "-shm"):
            path = db_path + suffix
            if os.path.exists(path):
                hashes[suffix] = file_sha256(path)
                label = "db" if suffix == "" else "db_sidecar"
                print(f"{label}={path} sha256={hashes[suffix]} bytes={os.path.getsize(path)}")
        for suffix, env_name in (
            ("", "EXPECT_DB_SHA256"),
            ("-wal", "EXPECT_WAL_SHA256"),
            ("-shm", "EXPECT_SHM_SHA256"),
        ):
            expected = os.environ.get(env_name)
            if expected:
                actual = hashes.get(suffix)
                if actual != expected:
                    print(f"{env_name.lower()}_mismatch=expected:{expected} actual:{actual}")
                    ok = False
                else:
                    print(f"{env_name.lower()}_pinned")
            elif suffix == "":
                print("db_sha256_unpinned")
        db = sqlite3.connect(f"file:{os.path.abspath(db_path)}?mode=ro", uri=True)
        try:
            tables = [row[0] for row in db.execute("select name from sqlite_master where type='table'")]
            missing = sorted({"audit_log", "run_events", "artifacts"} - set(tables))
            if missing:
                print("missing_tables=" + ",".join(missing))
                ok = False
            for table in tables:
                columns = [row[1] for row in db.execute(f'pragma table_info("{table}")')]
                if not columns:
                    continue
                scanned_tables += 1
                for row in db.execute(f'select * from "{table}"'):
                    total_rows += 1
                    for value in row:
                        if isinstance(value, str):
                            for name, secret in values.items():
                                hits[name] += value.count(secret)
            if "artifacts" in tables:
                artifact_columns = [row[1] for row in db.execute('pragma table_info("artifacts")')]
                if "path" in artifact_columns:
                    file_paths = [
                        row[0]
                        for row in db.execute("select path from artifacts where path is not null")
                    ]
        finally:
            db.close()

    if scanned_tables == 0:
        print("scanned_tables=0")
        ok = False
    print(f"scanned_rows={total_rows}")
    if total_rows == 0:
        ok = False

    walked = {os.path.abspath(path) for path in artifact_files}
    if not os.path.isdir(artifact_dir) and file_paths:
        print(f"unscanned_file_artifacts={len(file_paths)}")
        ok = False
    for path in file_paths:
        if not os.path.isfile(path):
            print(f"missing_artifact_file={path}")
            ok = False
        elif os.path.abspath(path) not in walked:
            print(f"artifact_file_not_walked={path}")
            ok = False
    if len(artifact_files) < len(file_paths):
        print(f"artifact_file_count_mismatch=walked:{len(artifact_files)} db:{len(file_paths)}")
        ok = False

    files = []
    if os.path.isfile(log_path):
        files.append(log_path)
    files.extend(artifact_files)
    files.extend(present_extras)
    for path in files:
        print(f"file={path} sha256={file_sha256(path)} bytes={os.path.getsize(path)}")
        with open(path, "rb") as handle:
            data = handle.read().decode("utf-8", "ignore")
        for name, secret in values.items():
            hits[name] += data.count(secret)

    print(f"artifact_files={len(artifact_files)} file_artifacts={len(file_paths)}")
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
