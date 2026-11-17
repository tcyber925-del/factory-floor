import { useEffect, useRef, useState } from 'react';
import type { DomainEvent } from '../../shared/types';

/**
 * Subscribes to the factory-filtered SSE stream. EventSource sends the session
 * cookie automatically, so no token is put in the URL.
 */
export function useFactoryEvents(
  factoryUid: string | undefined,
  onEvent: (event: DomainEvent) => void,
): { live: boolean } {
  const [live, setLive] = useState(false);
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    if (!factoryUid) return;
    const source = new EventSource(`/api/app/events?factory=${encodeURIComponent(factoryUid)}`);
    source.onopen = () => setLive(true);
    source.onerror = () => setLive(false);
    const listener = (event: MessageEvent) => {
      try {
        handler.current(JSON.parse(event.data) as DomainEvent);
      } catch {
        // A malformed event is ignored; the next projection refresh recovers.
      }
    };
    source.addEventListener('factory', listener);
    return () => {
      source.removeEventListener('factory', listener);
      source.close();
      setLive(false);
    };
  }, [factoryUid]);

  return { live };
}
