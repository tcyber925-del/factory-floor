import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { artifacts } from '../db/schema';
import type { ArtifactDto, ArtifactKind } from '../shared/types';
import { writeAudit } from './audit';
import { newId, uuid } from './ids';

/** Content at or above this size is written to disk instead of the database. */
const INLINE_LIMIT = 256 * 1024;

function toDto(row: typeof artifacts.$inferSelect): ArtifactDto {
  return {
    id: row.id,
    uid: row.uid,
    runId: row.runId,
    workItemId: row.workItemId,
    kind: row.kind as ArtifactKind,
    name: row.name,
    path: row.path,
    content: row.content,
    mime: row.mime,
    sha256: row.sha256,
    createdAt: row.createdAt,
  };
}

export interface CreateArtifactInput {
  runId?: string | null;
  workItemId?: string | null;
  kind: ArtifactKind;
  name: string;
  content: string;
  mime?: string;
  /** Directory for large artifacts; defaults to `<dataDir>/artifacts`. */
  dataDir: string;
}

/**
 * Artifact names come from the harness, which is the extension point for live
 * providers, so a name is untrusted input: keep the on-disk file inside the
 * run's artifact directory instead of letting `../` escape it.
 */
function safeArtifactFileName(name: string): string {
  const base = basename(name).replace(/[^\w.-]+/g, '_');
  return base === '' || base === '.' || base === '..' ? 'artifact' : base;
}

export function createArtifact(db: Db, input: CreateArtifactInput): ArtifactDto {
  const id = newId.artifact();
  const uid = uuid();
  const sha256 = createHash('sha256').update(input.content).digest('hex');
  const mime = input.mime ?? 'text/plain';
  let path: string | null = null;
  let content: string | null = input.content;
  if (Buffer.byteLength(input.content, 'utf8') >= INLINE_LIMIT) {
    const dir = join(input.dataDir, 'artifacts', input.runId ?? 'unscoped');
    mkdirSync(dir, { recursive: true });
    path = join(dir, safeArtifactFileName(input.name));
    writeFileSync(path, input.content);
    content = null;
  }
  db.transaction((tx) => {
    tx.insert(artifacts)
      .values({
        id,
        uid,
        runId: input.runId ?? null,
        workItemId: input.workItemId ?? null,
        kind: input.kind,
        name: input.name,
        path,
        content,
        mime,
        sha256,
        createdAt: new Date().toISOString(),
      })
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'artifact.created',
      subjectType: 'artifact',
      subjectId: id,
      detail: { kind: input.kind, name: input.name, runId: input.runId ?? null },
    });
  });
  return toDto(db.select().from(artifacts).where(eq(artifacts.id, id)).get()!);
}

export function listArtifactsForRun(db: Db, runId: string): ArtifactDto[] {
  return db
    .select()
    .from(artifacts)
    .where(eq(artifacts.runId, runId))
    .all()
    .map(toDto)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function listArtifactsForWorkItem(db: Db, workItemId: string): ArtifactDto[] {
  return db
    .select()
    .from(artifacts)
    .where(eq(artifacts.workItemId, workItemId))
    .all()
    .map(toDto)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
