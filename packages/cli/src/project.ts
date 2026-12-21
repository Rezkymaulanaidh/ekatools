import type { OpenProject } from "@ekatools/core";
import { openProject } from "@ekatools/core";
import type { CliContext } from "./context";

export interface OpenedProjectContext {
  project: OpenProject;
  close(): void;
}

export function openProjectContext(ctx: CliContext): OpenedProjectContext {
  const project = openProject(ctx.io.cwd);
  return {
    project,
    close(): void {
      project.dbHandle.close();
    },
  };
}
