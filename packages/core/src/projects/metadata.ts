import type { ProjectCategory, ProjectDto } from "@ekatools/shared";
import type { ProjectRow } from "../db/repositories/projects";
import { readProjectConfig } from "./config";

export interface ProjectOrganization {
  category: ProjectCategory;
  tags: string[];
}

export function readProjectOrganization(rootPath: string): ProjectOrganization {
  try {
    const config = readProjectConfig(rootPath);
    return { category: config.category, tags: config.tags };
  } catch {
    return { category: "other", tags: [] };
  }
}

export function enrichProjectDto(project: ProjectRow): ProjectDto {
  const organization = readProjectOrganization(project.rootPath);
  return {
    id: project.id,
    name: project.name,
    rootPath: project.rootPath,
    baseBranch: project.baseBranch,
    outputLanguage: project.outputLanguage,
    category: organization.category,
    tags: organization.tags,
    agentDefault: project.agentDefault,
    modelDefault: project.modelDefault,
    budgetTokens: project.budgetTokens,
    autoApprove: project.autoApprove,
    archivedAt: project.archivedAt,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}
