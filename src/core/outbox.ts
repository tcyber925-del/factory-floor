import { desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { outboxMessages } from '../db/schema';
import { createMessage } from './conversations';
import { newId, uuid } from './ids';

export type OutboxStatus = 'SIMULATED' | 'SENT' | 'FAILED';

export interface RecordOutboundInput {
  workItemId: string;
  provider: string;
  body: string;
  /**
   * The conversation message this send belongs to. The reply route already
   * wrote one, so echoing the same text as a second message would show it twice.
   */
  conversationId?: string;
  now?: () => string;
  /**
   * A provider credential. When absent the send is simulated: demo mode has no
   * credentials, and pretending a message reached Slack would be a lie in the
   * conversation the operator reads.
   */
  token?: string;
  /** The actual provider call. Injected so the failure path is testable. */
  send?: (input: { provider: string; body: string; token: string }) => Promise<void>;
  /**
   * Live mode: a missing sender or credential is a configuration error, not a
   * reason to record a simulated send (design D8).
   */
  requireSend?: boolean;
}

export interface RecordOutboundResult {
  id: string;
  status: OutboxStatus;
  conversationId: string | null;
}

export async function recordOutbound(
  db: Db,
  input: RecordOutboundInput,
): Promise<RecordOutboundResult> {
  const now = input.now ?? (() => new Date().toISOString());
  const timestamp = now();
  const id = newId.outboxMessage();

  let status: OutboxStatus;
  let error: string | null = null;

  if (input.requireSend === true && (input.send === undefined || !input.token)) {
    status = 'FAILED';
    error = input.send === undefined ? 'sender not configured' : 'credential not configured';
  } else if (input.token === undefined || input.token === '') {
    status = 'SIMULATED';
  } else if (input.send === undefined) {
    status = 'SIMULATED';
  } else {
    try {
      await input.send({ provider: input.provider, body: input.body, token: input.token });
      status = 'SENT';
    } catch (caught) {
      // A failed notification must not crash the work item's own run, but it
      // must not vanish either: the reason is stored and surfaced.
      status = 'FAILED';
      error = caught instanceof Error ? caught.message : String(caught);
    }
  }

  const conversationId =
    input.conversationId ??
    createMessage(db, {
      workItemId: input.workItemId,
      role: 'AGENT',
      agentId: null,
      content: input.body,
      metadata: { outbound: true, provider: input.provider, status, ...(error ? { error } : {}) },
      createdAt: timestamp,
    }).id;

  db.insert(outboxMessages)
    .values({
      id,
      uid: uuid(),
      workItemId: input.workItemId,
      conversationId,
      provider: input.provider,
      body: input.body,
      status,
      error,
      attemptedAt: status === 'SIMULATED' ? null : timestamp,
      createdAt: timestamp,
    })
    .run();

  return { id, status, conversationId };
}

export function listOutbound(db: Db, workItemId: string) {
  return db
    .select()
    .from(outboxMessages)
    .where(eq(outboxMessages.workItemId, workItemId))
    .orderBy(desc(outboxMessages.createdAt))
    .all();
}
