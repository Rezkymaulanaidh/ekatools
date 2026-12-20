import { useEffect, useState } from "react";
import { Layout } from "./components/Layout";
import { PlanView } from "./routes/PlanView";
import { ProjectOverview } from "./routes/ProjectOverview";

export type Route = { name: "overview"; projectId?: string } | { name: "plan"; projectId: string };

export function parseRoute(pathname: string): Route {
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  if (segments[0] === "p" && segments[1]) {
    const projectId = decodeURIComponent(segments[1]);
    if (segments[2] === "plan") {
      return { name: "plan", projectId };
    }
    return { name: "overview", projectId };
  }
  return { name: "overview" };
}

function currentPath(): string {
  return typeof window === "undefined" ? "/" : window.location.pathname;
}

export function App() {
  const [path, setPath] = useState(currentPath);

  useEffect(() => {
    const onPopState = () => setPath(currentPath());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = (nextPath: string) => {
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.pushState({}, "", nextPath);
    }
    setPath(nextPath);
  };

  const route = parseRoute(path);

  return (
    <Layout onHome={() => navigate("/")}>
      {route.name === "plan" ? (
        <PlanView projectId={route.projectId} onNavigate={navigate} />
      ) : (
        <ProjectOverview projectId={route.projectId} onNavigate={navigate} />
      )}
    </Layout>
  );
}
