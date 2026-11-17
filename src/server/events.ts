import type { DomainEvent, DomainEventType } from '../shared/types';

export type { DomainEvent, DomainEventType } from '../shared/types';

export interface PublishInput {
  type: DomainEventType;
  factoryId: string;
  factoryUid: string;
  workItemUid?: string;
  data?: Record<string, unknown>;
}

/**
 * In-process pub/sub with a bounded replay buffer. SSE clients reconnect with a
 * `Last-Event-ID` and replay everything newer than that sequence, so a dropped
 * connection does not silently lose events within the buffer window.
 */
export class EventBus {
  private seq = 0;
  private readonly buffer: DomainEvent[] = [];
  private readonly subscribers = new Set<(event: DomainEvent) => void>();
  private readonly capacity: number;

  constructor(capacity = 100) {
    this.capacity = capacity;
  }

  publish(input: PublishInput): DomainEvent {
    const event: DomainEvent = {
      ...input,
      seq: ++this.seq,
      at: new Date().toISOString(),
    };
    this.buffer.push(event);
    while (this.buffer.length > this.capacity) this.buffer.shift();
    for (const subscriber of this.subscribers) subscriber(event);
    return event;
  }

  subscribe(subscriber: (event: DomainEvent) => void): () => void {
    this.subscribers.add(subscriber);
    return () => this.subscribers.delete(subscriber);
  }

  replay(lastEventId?: number): DomainEvent[] {
    if (!lastEventId) return [];
    return this.buffer.filter((event) => event.seq > lastEventId);
  }

  get lastSeq(): number {
    return this.seq;
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    domainEvents: EventBus;
  }
}
