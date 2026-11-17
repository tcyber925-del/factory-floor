import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './components/ui/Toast';
import { isUnauthorized } from './lib/api';
import { clearSession } from './lib/session';
import './styles/tokens.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  // A 401 from any endpoint ends the session. The cached identity and every
  // other cached projection are dropped, so the app falls back to signed out
  // instead of showing state that belongs to a session that no longer exists.
  queryCache: new QueryCache({
    onError: (error) => {
      if (isUnauthorized(error)) clearSession(queryClient);
    },
  }),
  mutationCache: new MutationCache({
    onError: (error) => {
      if (isUnauthorized(error)) clearSession(queryClient);
    },
  }),
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
