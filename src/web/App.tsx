import { useQuery } from '@tanstack/react-query';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api, type User } from './lib/api';
import FactoryPage from './routes/Factory';
import Home from './routes/Home';
import Login from './routes/Login';

export default function App() {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<{ user: User }>('/api/app/me'),
  });

  if (me.isLoading) {
    return (
      <div className="grid min-h-screen place-items-center text-sm text-[var(--muted)]">
        Loading…
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={me.data ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/" element={me.data ? <Home /> : <Navigate to="/login" replace />} />
      <Route
        path="/factories/:uid"
        element={me.data ? <FactoryPage /> : <Navigate to="/login" replace />}
      />
      <Route path="*" element={<Navigate to={me.data ? '/' : '/login'} replace />} />
    </Routes>
  );
}
