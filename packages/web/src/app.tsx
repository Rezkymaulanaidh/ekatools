import { useEffect, useRef, useState } from "react";
import { Layout } from "./components/Layout";
import { recordAnalyticsEvent } from "./lib/analytics";
import { parseSettingsPath } from "./lib/settings";
import { BoardView } from "./routes/BoardView";
import { DeployView } from "./routes/DeployView";
import { InsightsView } from "./routes/InsightsView";
import { PlanView } from "./routes/PlanView";
import { ProjectOverview } from "./routes/ProjectOverview";
import { SettingsView } from "./routes/SettingsView";
import { TaskPreviewView } from "./routes/TaskPreviewView";
import { TaskReviewView } from "./routes/TaskReviewView";
import { TaskRunView } from "./routes/TaskRunView";

export type Route =
  | { name: "overview"; projectId?: string }
  | { name: "settings"; projectId: string | null }
  | { name: "plan"; projectId: string }
  | { name: "board"; projectId: string }
  | { name: "task"; projectId: string; taskId: string }
  | { name: "run"; projectId: string; taskId: string; runId: string }
  | { name: "preview"; projectId: string; taskId: string }
  | { name: "deploy"; projectId: string }
  | { name: "insights"; projectId: string };

export function parseRoute(pathname: string): Route {
  const settingsRoute = parseSettingsPath(pathname);
  if (settingsRoute) {
    return { name: "settings", projectId: settingsRoute.projectId };
  }
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  if (segments[0] !== "p" || !segments[1]) {
    return { name: "overview" };
  }
  const projectId = decodeURIComponent(segments[1]);
  if (segments[2] === "plan") {
    return { name: "plan", projectId };
  }
  if (segments[2] === "board") {
    return { name: "board", projectId };
  }
  if (segments[2] === "deploy") {
    return { name: "deploy", projectId };
  }
  if (segments[2] === "insights") {
    return { name: "insights", projectId };
  }
  if (segments[2] === "tasks" && segments[3] && segments[4] === "run" && segments[5]) {
    return {
      name: "run",
      projectId,
      taskId: decodeURIComponent(segments[3]),
      runId: decodeURIComponent(segments[5]),
    };
  }
  if (segments[2] === "tasks" && segments[3] && segments[4] === "preview") {
    return { name: "preview", projectId, taskId: decodeURIComponent(segments[3]) };
  }
  if (segments[2] === "tasks" && segments[3]) {
    return { name: "task", projectId, taskId: decodeURIComponent(segments[3]) };
  }
  return { name: "overview", projectId };
}

function currentPath(): string {
  return typeof window === "undefined" ? "/" : window.location.pathname;
}

export function App() {
  const [path, setPath] = useState(currentPath);
  const openedRef = useRef(false);
  const lastPageRef = useRef<string | null>(null);

  useEffect(() => {
    const onPopState = () => setPath(currentPath());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (openedRef.current) return;
    openedRef.current = true;
    recordAnalyticsEvent("app_open");
  }, []);

  useEffect(() => {
    if (lastPageRef.current === path) return;
    lastPageRef.current = path;
    const route = parseRoute(path);
    recordAnalyticsEvent("page_view", { page: route.name });
  }, [path]);

  const navigate = (nextPath: string) => {
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.pushState({}, "", nextPath);
    }
    setPath(nextPath);
  };

  const route = parseRoute(path);

  let view = (
    <ProjectOverview
      projectId={route.name === "overview" ? route.projectId : undefined}
      onNavigate={navigate}
    />
  );
  if (route.name === "settings") {
    view = <SettingsView projectId={route.projectId} onNavigate={navigate} />;
  } else if (route.name === "plan") {
    view = <PlanView projectId={route.projectId} onNavigate={navigate} />;
  } else if (route.name === "board") {
    view = <BoardView projectId={route.projectId} onNavigate={navigate} />;
  } else if (route.name === "task") {
    view = (
      <TaskReviewView projectId={route.projectId} taskId={route.taskId} onNavigate={navigate} />
    );
  } else if (route.name === "run") {
    view = (
      <TaskRunView
        projectId={route.projectId}
        taskId={route.taskId}
        runId={route.runId}
        onNavigate={navigate}
      />
    );
  } else if (route.name === "preview") {
    view = (
      <TaskPreviewView projectId={route.projectId} taskId={route.taskId} onNavigate={navigate} />
    );
  } else if (route.name === "deploy") {
    view = <DeployView projectId={route.projectId} onNavigate={navigate} />;
  } else if (route.name === "insights") {
    view = <InsightsView projectId={route.projectId} onNavigate={navigate} />;
  }

  const projectId = "projectId" in route ? route.projectId : undefined;
  const settingsPath = projectId ? `/p/${encodeURIComponent(projectId)}/settings` : "/settings";

  return (
    <Layout
      projectId={projectId ?? null}
      currentPath={path}
      onNavigate={navigate}
      onHome={() => navigate("/")}
      onSettings={() => navigate(settingsPath)}
      onProjectSelect={(nextProjectId) => navigate(`/p/${encodeURIComponent(nextProjectId)}`)}
    >
      {view}
    </Layout>
  );
}
