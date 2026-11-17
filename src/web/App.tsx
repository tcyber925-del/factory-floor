import { Navigate, Route, Routes } from 'react-router-dom';
import { useSession } from './lib/session';
import FactoryPage from './routes/Factory';
import FactoryNew from './routes/FactoryNew';
import FactorySettings from './routes/FactorySettings';
import Home from './routes/Home';
import Login from './routes/Login';
import WorkItemPage from './routes/WorkItem';

export default function App() {
  const me = useSession();

  // The redirect waits for the answer. `isPending` stays true until the
  // session check has settled, so a signed-in user who reloads the page is not
  // bounced through the login page.
  if (me.isPending) {
    return (
      <div className="grid min-h-screen place-items-center text-sm text-[var(--muted)]">
        Loading…
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={me.signedIn ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/" element={me.signedIn ? <Home /> : <Navigate to="/login" replace />} />
      <Route
        path="/factories/new"
        element={me.signedIn ? <FactoryNew /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid"
        element={me.signedIn ? <FactoryPage /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/settings"
        element={me.signedIn ? <FactorySettings /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/work-items/:uid"
        element={me.signedIn ? <WorkItemPage /> : <Navigate to="/login" replace />}
      />
      <Route path="*" element={<Navigate to={me.signedIn ? '/' : '/login'} replace />} />
    </Routes>
  );
}
