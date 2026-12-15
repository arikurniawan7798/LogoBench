import { lazy, Suspense, useEffect } from "react";
import { parseHash, useRoute, type Route } from "./router";
import { api, prefetch } from "./api";
import Home from "./pages/Home";
import { ToastProvider } from "./components/toast";
import { AppShell } from "./components/AppShell";
import { DemoProvider } from "./components/demo";
import { RouteErrorBoundary } from "./components/ErrorBoundary";
import { ShortcutsProvider } from "./components/Shortcuts";
import { Skeleton } from "./components/ui";

// Home is the landing page and ships in the main bundle; every other page is its own chunk, fetched on first visit.
const loadProject = () => import("./pages/Project");
const Project = lazy(loadProject);
const Settings = lazy(() => import("./pages/Settings"));
const ComparePage = lazy(() => import("./pages/ComparePage"));
const FormsPage = lazy(() => import("./pages/FormsPage"));
const ToolsPage = lazy(() => import("./pages/ToolsPage"));
const NotFound = lazy(() => import("./pages/NotFound"));

// A deep link to a project starts downloading its chunk right away, alongside the server's mode check, instead of
// after it (the lazy() above reuses this same request).
// Its first two requests (the project, and the review for the default tab) start now too, in parallel.
const initial = typeof window !== "undefined" ? parseHash(window.location.hash) : null;
if (initial?.page === "project") {
  void loadProject().catch(() => {});
  prefetch(`project:${initial.id}`, () => api.getProject(initial.id));
  if (initial.tab === "review") prefetch(`review:${initial.id}`, () => api.getReview(initial.id));
}

function Page({ route }: { route: Route }) {
  switch (route.page) {
    case "home":
      return <Home />;
    case "project":
      return <Project id={route.id} tab={route.tab} />;
    case "settings":
      return <Settings />;
    case "compare":
      return <ComparePage />;
    case "forms":
      return <FormsPage />;
    case "tools":
      return <ToolsPage />;
    default:
      return <NotFound />;
  }
}

const routeKey = (r: Route) => (r.page === "project" ? `project/${r.id}/${r.tab}` : r.page);

export default function App() {
  const route = useRoute();

  useEffect(() => {
    window.scrollTo?.(0, 0);
  }, [route.page]);

  return (
    <DemoProvider>
      <ToastProvider>
        <ShortcutsProvider route={route}>
          <AppShell route={route}>
            <RouteErrorBoundary resetKey={routeKey(route)}>
              <Suspense fallback={<Skeleton label="Loading page…" lines={4} />}>
                <Page route={route} />
              </Suspense>
            </RouteErrorBoundary>
          </AppShell>
        </ShortcutsProvider>
      </ToastProvider>
    </DemoProvider>
  );
}
