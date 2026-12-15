import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { appConfigQueryKey } from '../../src/web/lib/config';
import { clearSession, meQueryKey } from '../../src/web/lib/session';

describe('clearSession', () => {
  it('drops session projections but keeps the bootstrap app config', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(meQueryKey, { user: { id: 'usr_1' } });
    queryClient.setQueryData(appConfigQueryKey, { demoMode: true });
    queryClient.setQueryData(['work-items'], [{ id: 'wi_1' }]);

    clearSession(queryClient);

    expect(queryClient.getQueryData(meQueryKey)).toBeNull();
    expect(queryClient.getQueryData(appConfigQueryKey)).toEqual({ demoMode: true });
    expect(queryClient.getQueryData(['work-items'])).toBeUndefined();
  });
});
