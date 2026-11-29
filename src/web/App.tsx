import { Navigate, Route, Routes } from 'react-router-dom';
import { useSession } from './lib/session';
import FactoryPage from './routes/Factory';
import FactoryAgent from './routes/FactoryAgent';
import FactoryAutomation from './routes/FactoryAutomation';
import FactoryAutomations from './routes/FactoryAutomations';
import FactoryWebhook from './routes/FactoryWebhook';
import FactoryWebhooks from './routes/FactoryWebhooks';
import FactoryAgents from './routes/FactoryAgents';
import FactoryBenchmark from './routes/FactoryBenchmark';
import FactoryBenchmarks from './routes/FactoryBenchmarks';
import FactoryDefinition from './routes/FactoryDefinition';
import FactoryEnvironments from './routes/FactoryEnvironments';
import FactoryIntegrations from './routes/FactoryIntegrations';
import FactoryMcp from './routes/FactoryMcp';
import FactoryNew from './routes/FactoryNew';
import FactoryRouters from './routes/FactoryRouters';
import FactoryRunners from './routes/FactoryRunners';
import FactoryScorer from './routes/FactoryScorer';
import FactoryScorers from './routes/FactoryScorers';
import FactorySecrets from './routes/FactorySecrets';
import FactorySelfImprovement from './routes/FactorySelfImprovement';
import FactorySettings from './routes/FactorySettings';
import FactorySkills from './routes/FactorySkills';
import Home from './routes/Home';
import Login from './routes/Login';
import RunPage from './routes/Run';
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
        path="/factories/:uid/agents"
        element={me.signedIn ? <FactoryAgents /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/agents/:name"
        element={me.signedIn ? <FactoryAgent /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/routers"
        element={me.signedIn ? <FactoryRouters /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/runners"
        element={me.signedIn ? <FactoryRunners /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/environments"
        element={me.signedIn ? <FactoryEnvironments /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/automations"
        element={me.signedIn ? <FactoryAutomations /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/automations/:automationUid"
        element={me.signedIn ? <FactoryAutomation /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/webhooks"
        element={me.signedIn ? <FactoryWebhooks /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/webhooks/:webhookUid"
        element={me.signedIn ? <FactoryWebhook /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/skills"
        element={me.signedIn ? <FactorySkills /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/secrets"
        element={me.signedIn ? <FactorySecrets /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/mcp"
        element={me.signedIn ? <FactoryMcp /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/integrations"
        element={me.signedIn ? <FactoryIntegrations /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/definition"
        element={me.signedIn ? <FactoryDefinition /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/settings"
        element={me.signedIn ? <FactorySettings /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/scorers"
        element={me.signedIn ? <FactoryScorers /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/scorers/:scorerUid"
        element={me.signedIn ? <FactoryScorer /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/benchmarks"
        element={me.signedIn ? <FactoryBenchmarks /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/benchmarks/:benchmarkUid"
        element={me.signedIn ? <FactoryBenchmark /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/factories/:uid/self-improvement"
        element={me.signedIn ? <FactorySelfImprovement /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/work-items/:uid"
        element={me.signedIn ? <WorkItemPage /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/runs/:uid"
        element={me.signedIn ? <RunPage /> : <Navigate to="/login" replace />}
      />
      <Route path="*" element={<Navigate to={me.signedIn ? '/' : '/login'} replace />} />
    </Routes>
  );
}
