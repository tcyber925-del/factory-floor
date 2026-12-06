import { desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { outboxMessages } from '../db/schema';
import type { ConversationRole } from '../shared/types';
import { writeMessage, type MessageSummary } from './conversations';
import { newId, uuid } from './ids';
import { redact } from './live/http';

export type OutboxStatus = 'SIMULATED' | 'SENT' | 'FAILED';

export interface RecordOutboundInput {
  workItemId: string;
  provider: string;
  body: string;
  /** Role of the message this send belongs to. Defaults to an agent reply. */
  role?: ConversationRole;
  actorUserId?: string | null;
  metadata?: Record<string, unknown>;
  now?: () => string;
  /**
   * A provider credential. When absent the send is simulated: demo mode has no
   * credentials, and pretending a message reached Slack would be a lie in the
   * conversation the operator reads.
   */
  token?: string;
  /** The actual provider call. Injected so the failure path is testable. */
  send?: (input: { provider: string; body: string; token: string }) => Promise<void>;
  /** Why live mode cannot send, from `selectSender`. */
  missing?: 'sender' | 'target';
  /**
   * Live mode: a missing sender or credential is a configuration error, not a
   * reason to record a simulated send (design D8).
   */
  requireSend?: boolean;
}

export interface RecordOutboundResult {
  id: string;
  status: OutboxStatus;
  /** The stored reason a `FAILED` row carries, for callers that surface it. */
  error: string | null;
  conversationId: string;
  message: MessageSummary;
}

export async function recordOutbound(
  db: Db,
  input: RecordOutboundInput,
): Promise<RecordOutboundResult> {
  const now = input.now ?? (() => new Date().toISOString());
  // The reply time and the write time are different once a send suspends: using
  // the reply time for `updated_at` would let a slow provider backdate it.
  const requestedAt = now();
  const id = newId.outboxMessage();

  let status: OutboxStatus;
  let error: string | null = null;
  // Only a row that reached the provider gets a timestamp; a configuration
  // failure was never attempted, and saying otherwise misleads an operator
  // looking at the outbox.
  let attempted = false;

  if (input.requireSend === true && (input.send === undefined || !input.token)) {
    status = 'FAILED';
    if (input.missing === 'target') error = 'target not configured';
    else error = input.send === undefined ? 'sender not configured' : 'credential not configured';
  } else if (input.token === undefined || input.token === '') {
    status = 'SIMULATED';
  } else if (input.send === undefined) {
    status = 'SIMULATED';
  } else {
    try {
      attempted = true;
      await input.send({ provider: input.provider, body: input.body, token: input.token });
      status = 'SENT';
    } catch (caught) {
      // A failed notification must not crash the work item's own run, but it
      // must not vanish either: the reason is stored and surfaced. A sender can
      // echo its credential in a provider body, so scrub it here too.
      status = 'FAILED';
      const message = caught instanceof Error ? caught.message : String(caught);
      error = redact(message, [input.token]);
    }
  }

  const writtenAt = now();
  // The send already happened, so this transaction holds no network call. The
  // message and its outbox row are written together: the row shares the
  // message's audit entry, which is what the carve-out for `outbox_messages`
  // requires, and a failure cannot leave one without the other.
  const message = db.transaction((tx) => {
    const written = writeMessage(tx, {
      workItemId: input.workItemId,
      content: input.body,
      role: input.role ?? 'AGENT',
      agentId: null,
      // Outbound fields last: a caller's metadata must not be able to make the
      // message disagree with the outbox row.
      metadata: {
        ...input.metadata,
        outbound: true,
        provider: input.provider,
        status,
        ...(error ? { error } : {}),
      },
      createdAt: requestedAt,
      writtenAt,
      actorUserId: input.actorUserId ?? null,
    });
    tx.insert(outboxMessages)
      .values({
        id,
        uid: uuid(),
        workItemId: input.workItemId,
        conversationId: written.id,
        provider: input.provider,
        body: input.body,
        status,
        error,
        attemptedAt: attempted ? requestedAt : null,
        createdAt: writtenAt,
      })
      .run();
    return written;
  });

  return { id, status, error, conversationId: message.id, message };
}

export function listOutbound(db: Db, workItemId: string) {
  return db
    .select()
    .from(outboxMessages)
    .where(eq(outboxMessages.workItemId, workItemId))
    .orderBy(desc(outboxMessages.createdAt))
    .all();
}
